/**
 * Business units, phase 4, tried against a real PostgreSQL: a transfer to another unit's warehouse is a sale between
 * two companies. It enters the buyer as the buyer's own SKU and lot, priced at cost plus the inter-unit markup, with a
 * sale in the seller's journals and a purchase in the buyer's; the reconciliation report pairs the two.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dateOnlyFromToday } from "../../../prisma/seed/context";
import { INTER_UNIT_MARKUP_KEY } from "../accounting";
import { getDb } from "../db";
import { DomainError, type Actor } from "../domain";
import { postMovement } from "../inventory/posting";
import { approveTransfer, createTransfer, receiveTransfer, shipTransfer } from "../inventory/transfers";
import { valuationReceive } from "../inventory/valuation";
import { interUnitPairs } from "../reports/inter-unit";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();
const started = new Date(Date.now() - 1000);

let vrk: { id: string; code: string };
let brd: { id: string; code: string };
let admin: Actor;
let categoryId: string;
let dil: { id: string; code: string };
let brdDil: { id: string; code: string };
let dilBin: { id: string; code: string };
let brdBin: { id: string; code: string };
let previousMarkup: unknown;

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof DomainError && error.code === code);
}

/** A SKU of a unit with its default lot (the lot untracked stock is kept in). */
async function newSku(unitId: string, code: string, trackingType: "NONE" | "BATCH" = "NONE") {
  const sku = await db.sku.create({ data: { code, name: `Inter-unit ${code}`, categoryId, businessUnitId: unitId, trackingType } });
  const batch = await db.batch.create({ data: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true } });
  return { ...sku, defaultBatchId: batch.id };
}

/** Put stock on a shelf the legitimate way: a valuation receipt and a ledger movement in one transaction. */
async function stockUp(input: { warehouseId: string; binId: string; skuId: string; batchId: string; qty: number; unitCost: string }) {
  await db.$transaction(async (tx) => {
    const item = await tx.sku.findUniqueOrThrow({ where: { id: input.skuId } });
    await valuationReceive(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: item.costingMethod, batchId: input.batchId, qty: input.qty, unitCost: input.unitCost, receivedAt: new Date() });
    await postMovement(tx, {
      warehouseId: input.warehouseId, binId: input.binId, skuId: input.skuId, batchId: input.batchId, status: "AVAILABLE",
      qty: input.qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost: input.unitCost,
    });
  });
}

const storageBin = (warehouseId: string) =>
  db.bin.findFirstOrThrow({
    where: { warehouseId, status: "ACTIVE", sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
    orderBy: { code: "desc" },
    select: { id: true, code: true },
  });

async function send(skuId: string, qty: number) {
  const { id } = await createTransfer(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, submit: true, lines: [{ skuId, qty }] });
  await approveTransfer(admin, id);
  await shipTransfer(admin, id);
  return id;
}

beforeAll(async () => {
  vrk = await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true, code: true } });
  brd = await db.businessUnit.findUniqueOrThrow({ where: { code: "BRD" }, select: { id: true, code: true } });
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds: [] };
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  brdDil = await db.warehouse.findUniqueOrThrow({ where: { code: "BRD-DIL" }, select: { id: true, code: true } });
  dilBin = await storageBin(dil.id);
  brdBin = await storageBin(brdDil.id);
  previousMarkup = (await db.systemSetting.findUnique({ where: { key: INTER_UNIT_MARKUP_KEY } }))?.value;
  await db.systemSetting.upsert({ where: { key: INTER_UNIT_MARKUP_KEY }, update: { value: 10 }, create: { key: INTER_UNIT_MARKUP_KEY, value: 10 } });
});

afterAll(async () => {
  if (previousMarkup === undefined) await db.systemSetting.deleteMany({ where: { key: INTER_UNIT_MARKUP_KEY } });
  else await db.systemSetting.update({ where: { key: INTER_UNIT_MARKUP_KEY }, data: { value: previousMarkup as number } });
  await db.$disconnect();
});

describe("inter-unit transfers", () => {
  it("sells to the other unit at cost plus the markup, with a sale and a purchase in each unit's books", async () => {
    const item = await newSku(vrk.id, `IU-${uid}`);
    const twin = await newSku(brd.id, `IU-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 100, unitCost: "2.0000" });

    const { id } = await createTransfer(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, submit: true, lines: [{ skuId: item.id, qty: 40 }] });
    const created = await db.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(created.kind).toBe("INTER_UNIT");
    expect(created.markupPercent.toString()).toBe("10");
    expect([created.fromBusinessUnitId, created.toBusinessUnitId]).toEqual([vrk.id, brd.id]);
    expect(created.lines[0]!.toSkuId).toBe(twin.id);

    await approveTransfer(admin, id);
    await shipTransfer(admin, id);
    const [line] = await db.stockTransferLine.findMany({ where: { transferId: id } });
    expect(line!.unitPrice!.toString()).toBe("2.2");
    expect(line!.lineValue!.toString()).toBe("88");
    expect(line!.toBatchId).toBe(twin.defaultBatchId);

    const sale = await db.journalEntry.findFirstOrThrow({ where: { referenceId: id, type: "INTER_UNIT_SALE" }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    expect(sale.businessUnitId).toBe(vrk.id);
    expect(sale.lines.map((l) => [l.accountCode, l.debit.toString(), l.credit.toString()])).toEqual([
      ["5000", "80", "0"], ["1300", "0", "80"], ["1350", "88", "0"], ["4100", "0", "88"],
    ]);
    // Nothing booked by the buyer while the goods are on the road.
    expect(await db.journalEntry.count({ where: { referenceId: id, type: "INTER_UNIT_PURCHASE" } })).toBe(0);

    await receiveTransfer(admin, id, [{ lineId: line!.id, qty: 15, binCode: brdBin.code }]);
    await receiveTransfer(admin, id, [{ lineId: line!.id, qty: 25, binCode: brdBin.code }]);

    // The stock is the buyer's SKU now, valued at exactly the transfer price; the seller's SKU never entered.
    const value = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: brdDil.id, skuId: twin.id } } });
    expect([value.qtyOnHand.toString(), value.totalValue.toString()]).toEqual(["40", "88"]);
    expect(await db.stockBalance.count({ where: { warehouseId: brdDil.id, skuId: item.id } })).toBe(0);
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id } })).status).toBe("RECEIVED");

    const purchases = await db.journalEntry.findMany({ where: { referenceId: id, type: "INTER_UNIT_PURCHASE" }, include: { lines: true } });
    expect(purchases.every((p) => p.businessUnitId === brd.id)).toBe(true);
    expect(purchases.reduce((s, p) => s + p.totalAmount.toNumber(), 0)).toBe(88);
    expect(purchases.flatMap((p) => p.lines).filter((l) => l.accountCode === "2150").reduce((s, l) => s + l.credit.toNumber(), 0)).toBe(88);

    // The journal event carries the books it belongs to.
    const event = await db.outboxEvent.findFirstOrThrow({ where: { id: sale.outboxEventId! } });
    expect(event.businessUnitId).toBe(vrk.id);
    expect((event.payload as { businessUnit: string }).businessUnit).toBe("VRK");
  });

  it("moves a lot into a lot of the same number and dates in the buyer's SKU", async () => {
    const item = await newSku(vrk.id, `IUL-${uid}`, "BATCH");
    const twin = await newSku(brd.id, `IUL-${uid}`, "BATCH");
    const lot = await db.batch.create({ data: { skuId: item.id, batchNo: `LOT-${uid}`, expiryDate: dateOnlyFromToday(200) } });
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: lot.id, qty: 10, unitCost: "3.0000" });

    const id = await send(item.id, 10);
    const [line] = await db.stockTransferLine.findMany({ where: { transferId: id }, include: { toBatch: true } });
    expect(line!.toBatch!.skuId).toBe(twin.id);
    expect(line!.toBatch!.batchNo).toBe(lot.batchNo);
    expect(line!.toBatch!.expiryDate?.toISOString()).toBe(lot.expiryDate?.toISOString());
  });

  it("refuses an inter-unit transfer of a SKU the buyer does not carry", async () => {
    const item = await newSku(vrk.id, `IUX-${uid}`);
    await rejects(
      createTransfer(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, submit: false, lines: [{ skuId: item.id, qty: 1 }] }),
      "interUnitSkuMissing",
    );
  });

  it("keeps the kind honest in the database", async () => {
    const bcu = await db.warehouse.findUniqueOrThrow({ where: { code: "BCU" } });
    await expect(db.stockTransfer.create({ data: { transferNumber: `IU-A-${uid}`, fromWarehouseId: dil.id, toWarehouseId: brdDil.id } })).rejects.toThrow(/wms_unit/);
    await expect(db.stockTransfer.create({ data: { transferNumber: `IU-B-${uid}`, kind: "INTER_UNIT", fromWarehouseId: dil.id, toWarehouseId: bcu.id } })).rejects.toThrow(/wms_unit/);
    const ok = await db.stockTransfer.create({ data: { transferNumber: `IU-C-${uid}`, kind: "INTER_UNIT", fromWarehouseId: dil.id, toWarehouseId: brdDil.id } });
    // A receiving SKU of the seller's own unit is refused.
    const own = await newSku(vrk.id, `IUO-${uid}`);
    await expect(
      db.stockTransferLine.create({ data: { transferId: ok.id, lineNo: 1, skuId: own.id, batchId: own.defaultBatchId, toSkuId: own.id, qtyRequested: 1 } }),
    ).rejects.toThrow(/wms_unit/);
    await db.stockTransfer.update({ where: { id: ok.id }, data: { status: "CANCELLED" } });
  });

  it("pairs what each unit sold with what the other received", async () => {
    const item = await newSku(vrk.id, `IUR-${uid}`);
    const twin = await newSku(brd.id, `IUR-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 20, unitCost: "5.0000" });
    const id = await send(item.id, 20);
    const [line] = await db.stockTransferLine.findMany({ where: { transferId: id } });
    await receiveTransfer(admin, id, [{ lineId: line!.id, qty: 5, binCode: brdBin.code }]);

    // Only this test's transfer: the report for the buyer's unit, from the moment this one shipped.
    const shippedAt = (await db.stockTransfer.findUniqueOrThrow({ where: { id } })).shippedAt!;
    const pairs = await interUnitPairs(db, [brd.id], { from: shippedAt });
    const pair = pairs.find((p) => p.fromUnitId === vrk.id && p.toUnitId === brd.id)!;
    expect(pair.transfers).toBe(1);
    expect([pair.sold, pair.received, pair.inTransit, pair.cost, pair.margin].map((d) => d.toString())).toEqual(["110", "27.5", "82.5", "100", "10"]);
    expect(twin.id).toBeTruthy();
    expect(started.getTime()).toBeLessThanOrEqual(shippedAt.getTime());
  });
});
