/**
 * Business units (multi-unit phase 1), tried against a real PostgreSQL: the migration's backfill, the default
 * unit for rows created without one, and the database rules that keep each unit's stock and documents apart.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDb } from "../db";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string };
let brd: { id: string };
let categoryId: string;
const createdWarehouses: string[] = [];

/** A warehouse of the given unit. Codes start with "Z" so suites that take "the first active warehouse by code" keep theirs. */
async function newWarehouse(businessUnitId: string | undefined, tag: string) {
  const warehouse = await db.warehouse.create({
    data: { code: `ZBU-${tag}-${uid}`, name: `Unit test ${tag}`, ...(businessUnitId ? { businessUnitId } : {}) },
  });
  createdWarehouses.push(warehouse.id);
  return warehouse;
}

async function newSku(businessUnitId: string, tag: string) {
  return db.sku.create({ data: { code: `BU-${tag}-${uid}`, name: `Unit test SKU ${tag}`, categoryId, businessUnitId } });
}

beforeAll(async () => {
  vrk = await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true } });
  brd = await db.businessUnit.findUniqueOrThrow({ where: { code: "BRD" }, select: { id: true } });
  // GRO is a group-wide category (no unit), so SKUs of any unit may use it.
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
});

afterAll(async () => {
  await db.warehouse.updateMany({ where: { id: { in: createdWarehouses } }, data: { isActive: false } });
  await db.$disconnect();
});

describe("units of the group", () => {
  it("exist with Vorakai as the one default unit", async () => {
    const units = await db.businessUnit.findMany({ orderBy: { code: "asc" }, select: { code: true, isDefault: true } });
    expect(units.map((u) => u.code)).toEqual(expect.arrayContaining(["BRD", "LIC", "TTD", "VRK"]));
    expect(units.filter((u) => u.isDefault).map((u) => u.code)).toEqual(["VRK"]);
  });

  it("allow only one default unit", async () => {
    await expect(db.businessUnit.update({ where: { code: "BRD" }, data: { isDefault: true } })).rejects.toThrow();
  });

  it("own the existing master data, and the seeded brands are linked", async () => {
    const dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    expect(dil.businessUnitId).toBe(vrk.id);
    const sku = await db.sku.findUniqueOrThrow({ where: { code: "GRO-RIC-25" }, include: { brandRef: true } });
    expect(sku.businessUnitId).toBe(vrk.id);
    expect(sku.brandRef?.code).toBe("DILI-STAPLES");
    expect(sku.brandRef?.businessUnitId).toBe(vrk.id);
  });

  it("give rows created without a unit to the default unit", async () => {
    const warehouse = await newWarehouse(undefined, "DEF");
    expect(warehouse.businessUnitId).toBe(vrk.id);
  });
});

describe("one unit per stock row and document", () => {
  it("rejects a SKU's settings in another unit's warehouse", async () => {
    const warehouse = await newWarehouse(brd.id, "BRD1");
    const sku = await newSku(vrk.id, "S1");
    await expect(db.skuWarehouseSetting.create({ data: { skuId: sku.id, warehouseId: warehouse.id } })).rejects.toThrow(/wms_unit/);
  });

  it("accepts the same row inside one unit", async () => {
    const warehouse = await newWarehouse(brd.id, "BRD2");
    const sku = await newSku(brd.id, "S2");
    await expect(db.skuWarehouseSetting.create({ data: { skuId: sku.id, warehouseId: warehouse.id } })).resolves.toBeTruthy();
  });

  it("rejects a transfer between warehouses of two units", async () => {
    const [from, to] = [await newWarehouse(vrk.id, "TRF1"), await newWarehouse(brd.id, "TRF2")];
    await expect(
      db.stockTransfer.create({ data: { transferNumber: `TRF-BU-${uid}`, fromWarehouseId: from.id, toWarehouseId: to.id } }),
    ).rejects.toThrow(/wms_unit/);
  });

  it("rejects linking a SKU to another unit's supplier, channel or brand", async () => {
    const sku = await newSku(vrk.id, "S3");
    const supplier = await db.supplier.create({ data: { code: `SUP-BU-${uid}`, name: "Branditall supplier", businessUnitId: brd.id } });
    const channel = await db.salesChannel.create({ data: { code: `CH-BU-${uid}`, name: "Branditall channel", type: "MANUAL", businessUnitId: brd.id } });
    const brand = await db.brand.create({ data: { code: `BR-${uid}`, name: "Branditall brand", businessUnitId: brd.id } });

    await expect(db.skuSupplier.create({ data: { skuId: sku.id, supplierId: supplier.id } })).rejects.toThrow(/wms_unit/);
    await expect(db.channelListing.create({ data: { skuId: sku.id, salesChannelId: channel.id, externalSku: `X-${uid}` } })).rejects.toThrow(/wms_unit/);
    await expect(db.sku.update({ where: { id: sku.id }, data: { brandId: brand.id } })).rejects.toThrow(/wms_unit/);
  });
});

describe("moving a row to another unit", () => {
  it("is refused while the SKU's warehouse stays behind, and allowed when both move together", async () => {
    const warehouse = await newWarehouse(vrk.id, "MOVE");
    const sku = await newSku(vrk.id, "MOVE");
    await db.skuWarehouseSetting.create({ data: { skuId: sku.id, warehouseId: warehouse.id } });

    // Checked at commit: the SKU alone would leave its warehouse settings in Vorakai.
    await expect(
      db.$transaction(async (tx) => {
        await tx.sku.update({ where: { id: sku.id }, data: { businessUnitId: brd.id } });
      }),
    ).rejects.toThrow(/wms_unit/);
    expect((await db.sku.findUniqueOrThrow({ where: { id: sku.id } })).businessUnitId).toBe(vrk.id);

    await db.$transaction(async (tx) => {
      await tx.warehouse.update({ where: { id: warehouse.id }, data: { businessUnitId: brd.id } });
      await tx.sku.update({ where: { id: sku.id }, data: { businessUnitId: brd.id } });
    });
    expect((await db.sku.findUniqueOrThrow({ where: { id: sku.id } })).businessUnitId).toBe(brd.id);
  });
});
