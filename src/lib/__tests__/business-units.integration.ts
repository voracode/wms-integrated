/**
 * Business units (multi-unit phase 1), tried against a real PostgreSQL: the migration's backfill, the default
 * unit for rows created without one, and the database rules that keep each unit's stock and documents apart.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createUser } from "../admin/users";
import { loadSessionUser } from "../auth/authenticate";
import { getDb } from "../db";
import { canUseBusinessUnit, type Actor } from "../domain";
import { createPurchaseOrder } from "../inbound/purchase-orders";
import { createTransfer } from "../inventory/transfers";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string };
let brd: { id: string };
let categoryId: string;
let admin: Actor;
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
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [] };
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
    const sku = await db.sku.findFirstOrThrow({ where: { code: "GRO-RIC-25" }, include: { brandRef: true } });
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

describe("a user limited to some units", () => {
  /** A user written straight to the database, so the session snapshot is tested apart from the admin screen's rules. */
  async function userWith(data: { allWarehouses: boolean; allBusinessUnits: boolean; units: string[]; warehouses: string[] }) {
    return db.user.create({
      data: {
        email: `bu-${randomUUID().slice(0, 8)}@example.test`, name: "Unit test user", role: "FINANCE_AUDITOR", passwordHash: "x",
        allWarehouses: data.allWarehouses, allBusinessUnits: data.allBusinessUnits,
        businessUnitAccess: { create: data.units.map((businessUnitId) => ({ businessUnitId })) },
        warehouseAccess: { create: data.warehouses.map((warehouseId) => ({ warehouseId })) },
      },
    });
  }

  it("with 'all warehouses' gets only the warehouses of their units, never the flag itself", async () => {
    const [branditall, vorakai] = [await newWarehouse(brd.id, "ACC1"), await newWarehouse(vrk.id, "ACC2")];
    const user = await userWith({ allWarehouses: true, allBusinessUnits: false, units: [brd.id], warehouses: [] });
    const session = await loadSessionUser(user.id);
    expect(session?.allWarehouses).toBe(false);
    expect(session?.allBusinessUnits).toBe(false);
    expect(session?.businessUnitIds).toEqual([brd.id]);
    expect(session?.warehouseIds).toContain(branditall.id);
    expect(session?.warehouseIds).not.toContain(vorakai.id);
    expect(session?.warehouseIds).not.toContain((await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } })).id);
  });

  it("loses a warehouse granted outside their units", async () => {
    const vorakai = await newWarehouse(vrk.id, "ACC3");
    const user = await userWith({ allWarehouses: false, allBusinessUnits: false, units: [brd.id], warehouses: [vorakai.id] });
    expect((await loadSessionUser(user.id))?.warehouseIds).toEqual([]);
  });

  it("with every unit and every warehouse keeps both flags", async () => {
    const user = await userWith({ allWarehouses: true, allBusinessUnits: true, units: [], warehouses: [] });
    const session = await loadSessionUser(user.id);
    expect(session?.allWarehouses).toBe(true);
    expect(session?.allBusinessUnits).toBe(true);
    expect(session?.businessUnitIds).toEqual(expect.arrayContaining([vrk.id, brd.id]));
  });

  it("is checked by the domain guard", () => {
    const limited = { allWarehouses: false, allBusinessUnits: false, businessUnitIds: [brd.id] };
    expect(canUseBusinessUnit(limited, brd.id)).toBe(true);
    expect(canUseBusinessUnit(limited, vrk.id)).toBe(false);
    // System and API actors say nothing about units: allowed every warehouse means allowed every unit.
    expect(canUseBusinessUnit({ allWarehouses: true }, vrk.id)).toBe(true);
    expect(canUseBusinessUnit({ allWarehouses: false }, vrk.id)).toBe(false);
  });
});

describe("user administration", () => {
  const newUser = (extra: Record<string, unknown>) => ({
    email: `bu-admin-${randomUUID().slice(0, 8)}@example.test`, name: "Unit admin test", role: "OPERATOR" as const, warehouseIds: [] as string[], ...extra,
  });

  it("gives a user without explicit units the units of their warehouses", async () => {
    const dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    const { id } = await createUser(admin, newUser({ warehouseIds: [dil.id], defaultWarehouseId: dil.id }));
    const access = await db.userBusinessUnit.findMany({ where: { userId: id } });
    expect(access.map((a) => a.businessUnitId)).toEqual([vrk.id]);
  });

  it("refuses a warehouse outside the chosen units", async () => {
    const dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    await expect(createUser(admin, newUser({ warehouseIds: [dil.id], businessUnitIds: [brd.id] }))).rejects.toThrow(/userWarehouseOutsideUnits/);
  });

  it("keeps 'all units' for the roles that may hold 'all warehouses'", async () => {
    const dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    await expect(createUser(admin, newUser({ warehouseIds: [dil.id], allBusinessUnits: true }))).rejects.toThrow(/userAllUnitsRole/);
  });
});

describe("documents of one unit", () => {
  it("refuse a supplier or SKU of another unit on a purchase order", async () => {
    const warehouse = await newWarehouse(vrk.id, "PO");
    const supplier = await db.supplier.create({ data: { code: `SUP-BU2-${uid}`, name: "Branditall supplier 2", businessUnitId: brd.id } });
    const sku = await newSku(vrk.id, "PO");
    await expect(
      createPurchaseOrder(admin, { supplierId: supplier.id, warehouseId: warehouse.id, expectedDate: null, notes: null, release: false, lines: [{ skuId: sku.id, qty: 1, unitCost: "1.0000" }] }),
    ).rejects.toThrow(/businessUnitMismatch/);
  });

  it("refuse a transfer to another unit of a SKU that unit does not carry", async () => {
    const [from, to] = [await newWarehouse(vrk.id, "TR1"), await newWarehouse(brd.id, "TR2")];
    const sku = await newSku(vrk.id, "TR");
    await expect(
      createTransfer(admin, { fromWarehouseId: from.id, toWarehouseId: to.id, notes: null, submit: false, lines: [{ skuId: sku.id, qty: 1 }] }),
    ).rejects.toThrow(/interUnitSkuMissing/);
  });
});
