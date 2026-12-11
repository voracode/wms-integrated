/**
 * Store replenishment against a real PostgreSQL: a channel whose orders restock the unit's own shop. Shipping moves the
 * goods' value to inventory in transit (no cost of goods sold), the shop is told each line's cost so its books can take
 * over exactly that value, and a return from the shop comes back out of transit.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dateOnlyFromToday } from "../../../../prisma/seed/context";
import { getDb } from "../../db";
import { DomainError, type Actor } from "../../domain";
import { postMovement } from "../../inventory/posting";
import { valuationReceive } from "../../inventory/valuation";
import { createSalesOrder, type CreateOrderInput } from "../orders";
import { closePackage, openPackage, scanPackItem } from "../packing";
import { confirmPick, createWave, releaseWave } from "../picking";
import { authorizeRma, createRma, receiveRma } from "../returns";
import { addShipmentToManifest, closeManifest, createManifest, createShipment, handOverManifest } from "../shipping";

const db = getDb();

let manager: Actor;
let operator: Actor;
let dil: { id: string; code: string };
let vrkId: string;
let shopChannel: { id: string; code: string };
let courierId: string;
let shelfId: string;
const sku: Record<string, { id: string; code: string }> = {};

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DomainError ${code}`).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
}

/** A fresh lot on my shelf, oldest and first to expire, so allocation takes it. */
async function stockUp(code: string, qty: number, unitCost: string) {
  const item = sku[code]!;
  const batch = await db.batch.create({
    data: { skuId: item.id, batchNo: `SR-${randomUUID().slice(0, 8)}`, expiryDate: dateOnlyFromToday(150), receivedAt: new Date(Date.now() - 5000 * 86_400_000) },
  });
  await db.$transaction(async (tx) => {
    const row = await tx.sku.findUniqueOrThrow({ where: { id: item.id } });
    await valuationReceive(tx, { warehouseId: dil.id, skuId: item.id, method: row.costingMethod, batchId: batch.id, qty, unitCost, receivedAt: new Date() });
    await postMovement(tx, { warehouseId: dil.id, binId: shelfId, skuId: item.id, batchId: batch.id, status: "AVAILABLE", qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost });
  });
}

function shopOrder(lines: { code: string; qty: number; externalLineId?: string }[], over: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    salesChannelId: shopChannel.id, externalOrderId: `PO-${randomUUID().slice(0, 10)}`, warehouseId: dil.id, priority: "NORMAL",
    customerName: "Toko Test", shipToName: "Toko Test", shipToLine1: "Rua da Loja 1", shipToCity: "Dili", preferredCourierId: courierId,
    lines: lines.map((l) => ({ skuId: sku[l.code]!.id, qty: l.qty, unitPrice: 2, externalLineId: l.externalLineId })), allocate: true, ...over,
  };
}

/** Pick, pack, label, manifest and hand over one order; returns its shipment. */
async function shipOrder(orderId: string) {
  const wave = await createWave(manager, { warehouseId: dil.id, strategy: "WAVE", orderIds: [orderId] });
  await releaseWave(manager, wave.id);
  for (const task of await db.pickTask.findMany({ where: { waveId: wave.id }, orderBy: { routeSequence: "asc" }, include: { bin: true, sku: true } })) {
    await confirmPick(operator, { taskId: task.id, binCode: task.bin.code, itemCode: task.sku.code, qty: task.qtyToPick.toNumber() });
  }
  const pkg = await openPackage(operator, orderId);
  for (const line of await db.salesOrderLine.findMany({ where: { salesOrderId: orderId }, include: { sku: true } })) {
    await scanPackItem(operator, { packageId: pkg.id, code: line.sku.code, qty: line.qtyPicked.toNumber() });
  }
  await closePackage(operator, { packageId: pkg.id, weightKg: 2 });
  const shipment = await createShipment(operator, { orderId, courierId });
  const manifest = await createManifest(operator, { warehouseId: dil.id, courierId });
  await addShipmentToManifest(operator, manifest.id, shipment.awbNumber);
  await closeManifest(operator, manifest.id);
  await handOverManifest(operator, { manifestId: manifest.id, scannedAwbs: [shipment.awbNumber], driverName: "Driver", receivedByName: "Shop" });
  return shipment;
}

const accountTotals = (lines: { accountCode: string; debit: { toNumber(): number }; credit: { toNumber(): number } }[], code: string) => ({
  debit: lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l.debit.toNumber(), 0),
  credit: lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l.credit.toNumber(), 0),
});

beforeAll(async () => {
  [manager, operator] = [await actorFor("manager@wms.local"), await actorFor("operator1@wms.local")];
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  vrkId = (await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true } })).id;
  courierId = (await db.courier.findFirstOrThrow({ where: { code: "DILI-EXP" } })).id;
  // A shop channel of the warehouse's own unit, so the test shares the seeded stock and SKUs of DIL.
  shopChannel = await db.salesChannel.upsert({
    where: { code: "TEST-SHOP" },
    create: { code: "TEST-SHOP", name: "Test shop replenishment", type: "MANUAL", fulfilment: "STORE_REPLENISHMENT", businessUnitId: vrkId, slaHours: 48 },
    update: { fulfilment: "STORE_REPLENISHMENT", isActive: true },
    select: { id: true, code: true },
  });
  for (const code of ["PCA-SHA-200", "PCA-TPA-100"]) sku[code] = await db.sku.findFirstOrThrow({ where: { code }, select: { id: true, code: true } });
  await db.channelListing.upsert({
    where: { salesChannelId_skuId: { salesChannelId: shopChannel.id, skuId: sku["PCA-SHA-200"]!.id } },
    create: { salesChannelId: shopChannel.id, skuId: sku["PCA-SHA-200"]!.id, externalSku: "V-SHAMPOO" },
    update: { externalSku: "V-SHAMPOO", isActive: true },
  });
  const zone = await db.zone.upsert({
    where: { warehouseId_code: { warehouseId: dil.id, code: "SRT" } },
    create: { warehouseId: dil.id, code: "SRT", name: "Store replenishment test shelves", type: "STORAGE" },
    update: {},
  });
  shelfId = (await db.bin.upsert({
    where: { warehouseId_code: { warehouseId: dil.id, code: "SRT-01" } },
    create: { warehouseId: dil.id, zoneId: zone.id, code: "SRT-01", pickSequence: 9900, sizeClass: "LARGE" },
    update: {},
  })).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("store replenishment", () => {
  it("moves shipped goods to inventory in transit, books no cost of goods sold, and tells the shop each line's cost", async () => {
    await stockUp("PCA-SHA-200", 10, "1.3333");
    await stockUp("PCA-TPA-100", 10, "0.7777");
    const { id: orderId } = await createSalesOrder(manager, shopOrder([{ code: "PCA-SHA-200", qty: 3, externalLineId: "L1" }, { code: "PCA-TPA-100", qty: 2, externalLineId: "L2" }]));
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).fulfilment).toBe("STORE_REPLENISHMENT");

    const shipment = await shipOrder(orderId);

    expect(await db.journalEntry.count({ where: { type: "COGS", referenceId: shipment.id } })).toBe(0);
    const journal = await db.journalEntry.findFirstOrThrow({ where: { type: "STORE_REPLENISHMENT", referenceId: shipment.id }, include: { lines: true } });
    const transit = accountTotals(journal.lines, "1310");
    const inventory = accountTotals(journal.lines, "1300");
    expect(transit.credit).toBe(0);
    expect(inventory.debit).toBe(0);
    expect(transit.debit).toBeCloseTo(inventory.credit, 2);
    expect(journal.lines.some((l) => l.accountCode === "5000")).toBe(false);
    expect(journal.channelCode).toBe(shopChannel.code);

    // The value that left the warehouse's valuation is what moved to transit (to the cent).
    const shipRows = await db.stockLedger.findMany({ where: { referenceType: "SHIPMENT", referenceId: shipment.id, movementType: "SHIP" } });
    const shippedValue = shipRows.reduce((s, r) => s - (r.valueChange?.toNumber() ?? 0), 0);
    expect(transit.debit).toBeCloseTo(shippedValue, 2);

    // `order.shipped` goes to every endpoint of the unit, so it never carries a cost.
    const shippedEvent = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: orderId, eventType: "order.shipped" } });
    expect((shippedEvent.payload as { lines: Record<string, unknown>[] }).lines.every((l) => !("unitCost" in l) && !("cost" in l))).toBe(true);

    // The shop is told each order line on `replenishment.shipped`: its own SKU (when listed), its own line id and the
    // cost, one entry per line, summing to the journal.
    const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: orderId, eventType: "replenishment.shipped" } });
    const payload = event.payload as { channel: string; total: string; lines: { sku: string; qty: string; externalSku: string | null; externalLineId: string | null; unitCost: string; cost: string }[] };
    expect(payload.channel).toBe(shopChannel.code);
    expect(payload.total).toBe(journal.totalAmount.toFixed(2));
    const lines = payload.lines;
    expect(lines).toHaveLength(2);
    const shampoo = lines.find((l) => l.sku === "PCA-SHA-200")!;
    const paste = lines.find((l) => l.sku === "PCA-TPA-100")!;
    expect(shampoo).toMatchObject({ externalSku: "V-SHAMPOO", externalLineId: "L1", qty: "3" });
    expect(paste).toMatchObject({ externalSku: null, externalLineId: "L2", qty: "2" });
    for (const l of lines) {
      expect(l.unitCost).toMatch(/^\d+\.\d{4}$/);
      expect(l.cost).toMatch(/^\d+\.\d{2}$/);
      expect(Number(l.cost)).toBeGreaterThan(0);
      expect(Number(l.unitCost) * Number(l.qty)).toBeCloseTo(Number(l.cost), 2);
    }
    // Each line's cost is what left the valuation for that SKU, and together they are the journal, to the cent.
    const valueOf = (skuId: string) => shipRows.filter((r) => r.skuId === skuId).reduce((s, r) => s - (r.valueChange?.toNumber() ?? 0), 0);
    expect(Number(shampoo.cost)).toBeCloseTo(valueOf(sku["PCA-SHA-200"]!.id), 2);
    expect(Number(paste.cost)).toBeCloseTo(valueOf(sku["PCA-TPA-100"]!.id), 2);
    expect(Math.round(lines.reduce((s, l) => s + Number(l.cost), 0) * 100)).toBe(Math.round(journal.totalAmount.toNumber() * 100));
  });

  it("brings goods returned by the shop back out of inventory in transit", async () => {
    await stockUp("PCA-SHA-200", 5, "2.0000");
    const { id: orderId } = await createSalesOrder(manager, shopOrder([{ code: "PCA-SHA-200", qty: 4 }]));
    await shipOrder(orderId);
    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    const sent = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: orderId, eventType: "replenishment.shipped" } });
    const shippedUnitCost = Number((sent.payload as { lines: { unitCost: string }[] }).lines[0]!.unitCost);

    const rma = await createRma(operator, { salesOrderId: orderId, reason: "OTHER", lines: [{ salesOrderLineId: line.id, qty: 1 }] });
    await authorizeRma(manager, rma.id);
    const rmaLine = await db.rmaLine.findFirstOrThrow({ where: { rmaId: rma.id } });
    await receiveRma(operator, rma.id, [{ lineId: rmaLine.id, qty: 1 }]);

    expect(await db.journalEntry.count({ where: { type: "COGS", referenceType: "RMA", referenceId: rma.id } })).toBe(0);
    const back = await db.journalEntry.findFirstOrThrow({ where: { type: "STORE_REPLENISHMENT", referenceType: "RMA", referenceId: rma.id }, include: { lines: true } });
    const inventory = accountTotals(back.lines, "1300");
    const transit = accountTotals(back.lines, "1310");
    expect(inventory.debit).toBeGreaterThan(0);
    expect(inventory.debit).toBeCloseTo(shippedUnitCost, 2); // the value it left for the shop with, so transit clears
    expect(inventory.credit).toBe(0);
    expect(transit).toEqual({ debit: 0, credit: inventory.debit });
    expect(back.lines.some((l) => l.accountCode === "5000")).toBe(false);
  });

  it("books by the fulfilment the order was placed with, which the database keeps fixed", async () => {
    await stockUp("PCA-TPA-100", 4, "1.0000");
    const { id: before } = await createSalesOrder(manager, shopOrder([{ code: "PCA-TPA-100", qty: 2 }]));
    await db.salesChannel.update({ where: { id: shopChannel.id }, data: { fulfilment: "CUSTOMER" } });
    try {
      const { id: after } = await createSalesOrder(manager, shopOrder([{ code: "PCA-TPA-100", qty: 1 }]));
      expect((await db.salesOrder.findUniqueOrThrow({ where: { id: after } })).fulfilment).toBe("CUSTOMER");

      // The order placed before the change still ships as replenishment.
      const shipment = await shipOrder(before);
      expect(await db.journalEntry.count({ where: { type: "STORE_REPLENISHMENT", referenceId: shipment.id } })).toBe(1);
      expect(await db.journalEntry.count({ where: { type: "COGS", referenceId: shipment.id } })).toBe(0);
    } finally {
      await db.salesChannel.update({ where: { id: shopChannel.id }, data: { fulfilment: "STORE_REPLENISHMENT" } });
    }
    await expect(db.salesOrder.update({ where: { id: before }, data: { fulfilment: "CUSTOMER" } })).rejects.toThrow(/fulfilment of a sales order cannot change/);
  });

  it("refuses order lines that cannot each keep their own channel line id", async () => {
    await rejects(createSalesOrder(manager, shopOrder([{ code: "PCA-TPA-100", qty: 1, externalLineId: "A" }, { code: "PCA-TPA-100", qty: 1, externalLineId: "B" }], { allocate: false })), "orderLineIdMismatch");
    await rejects(createSalesOrder(manager, shopOrder([{ code: "PCA-TPA-100", qty: 1, externalLineId: "A" }, { code: "PCA-SHA-200", qty: 1, externalLineId: "A" }], { allocate: false })), "orderLineIdDuplicate");
    await rejects(createSalesOrder(manager, shopOrder([{ code: "PCA-TPA-100", qty: 1, externalLineId: "A" }, { code: "PCA-TPA-100", qty: 1 }], { allocate: false })), "orderLineIdMismatch");
  });
});
