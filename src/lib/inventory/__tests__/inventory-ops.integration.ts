/**
 * Phase 4 against a real PostgreSQL: FEFO/FIFO allocation under concurrency, the inter-warehouse transfer workflow
 * and the cycle-count approval flow, with the database's own guarantees (CHECKs, append-only ledger, balanced
 * journals) in play.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dateOnlyFromToday } from "../../../../prisma/seed/context";
import { getDb } from "../../db";
import { DomainError, type Actor } from "../../domain";
import { allocateStock, releaseAllocations } from "../allocation";
import {
  addUnlistedCountLine, approveCount, cancelCount, createCount, rejectCount, requestRecount, saveCountLine, submitCount,
} from "../counts";
import { postMovement } from "../posting";
import { approveTransfer, cancelTransfer, createTransfer, receiveTransfer, requestTransfer, shipTransfer } from "../transfers";
import { valuationReceive } from "../valuation";

const db = getDb();

let manager: Actor;
let controller: Actor;
let operator: Actor;
let outsider: Actor;
let dil: { id: string; code: string };
let bcu: { id: string; code: string };
const sku: Record<string, { id: string; code: string; defaultBatchId: string }> = {};
let dilBins: { id: string; code: string; barcode: string | null }[] = [];
let bcuBin: { id: string; code: string };

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DomainError ${code}`).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
}

/** Put stock on a shelf the legitimate way: a valuation receipt and a ledger movement in one transaction. */
async function stockUp(input: { warehouseId: string; binId: string; skuId: string; batchId: string; qty: number; unitCost?: string; status?: "AVAILABLE" | "QUARANTINE" }) {
  const unitCost = input.unitCost ?? "1.0000";
  await db.$transaction(async (tx) => {
    const item = await tx.sku.findUniqueOrThrow({ where: { id: input.skuId } });
    await valuationReceive(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: item.costingMethod, batchId: input.batchId, qty: input.qty, unitCost, receivedAt: new Date() });
    await postMovement(tx, {
      warehouseId: input.warehouseId, binId: input.binId, skuId: input.skuId, batchId: input.batchId, status: input.status ?? "AVAILABLE",
      qty: input.qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost,
    });
  });
}

const onHand = async (binId: string, skuId: string, batchId?: string, status: "AVAILABLE" | "QUARANTINE" = "AVAILABLE") =>
  (await db.stockBalance.aggregate({ where: { binId, skuId, status, ...(batchId ? { batchId } : {}) }, _sum: { qtyOnHand: true } }))._sum.qtyOnHand?.toNumber() ?? 0;

const valuationOf = async (warehouseId: string, skuId: string) =>
  db.inventoryValuation.findUnique({ where: { warehouseId_skuId: { warehouseId, skuId } } });

async function newBatch(skuId: string, over: { expiryDays?: number | null; receivedDaysAgo?: number } = {}) {
  return db.batch.create({
    data: {
      skuId, batchNo: `IO-${randomUUID().slice(0, 8)}`,
      expiryDate: over.expiryDays == null ? null : dateOnlyFromToday(over.expiryDays),
      receivedAt: new Date(Date.now() - (over.receivedDaysAgo ?? 0) * 86_400_000),
    },
  });
}

async function newOrderLine(skuId: string, qty: number) {
  const channel = await db.salesChannel.findFirstOrThrow();
  const uid = randomUUID().slice(0, 8);
  const order = await db.salesOrder.create({
    data: {
      orderNumber: `SO-IO-${uid}`, salesChannelId: channel.id, externalOrderId: `EXT-${uid}`, warehouseId: dil.id,
      orderedAt: new Date(), slaDueAt: new Date(Date.now() + 86_400_000), customerName: "Test", shipToName: "Test", shipToLine1: "Rua 1",
      lines: { create: [{ lineNo: 1, skuId, qtyOrdered: qty }] },
    },
    include: { lines: true },
  });
  return order.lines[0]!;
}

beforeAll(async () => {
  [manager, controller, operator] = [await actorFor("manager@wms.local"), await actorFor("controller@wms.local"), await actorFor("operator1@wms.local")];
  outsider = { ...operator, role: "WAREHOUSE_MANAGER", warehouseIds: [], allWarehouses: false };
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  bcu = await db.warehouse.findUniqueOrThrow({ where: { code: "BCU" }, select: { id: true, code: true } });
  // One SKU per scenario, so stock left by one test never changes what another can allocate.
  for (const code of ["HOU-SOA-100", "HOU-TPR-12", "HOU-DET-2K", "GRO-SUG-1K", "ELE-LED-9W", "ELE-CHG-C20"]) {
    const row = await db.sku.findUniqueOrThrow({ where: { code }, select: { id: true, code: true } });
    const batch = await db.batch.findFirstOrThrow({ where: { skuId: row.id, isDefault: true }, select: { id: true } });
    sku[code] = { ...row, defaultBatchId: batch.id };
  }
  // Bins the inbound tests do not use (they take the first ones by code).
  dilBins = (await db.bin.findMany({
    where: { warehouseId: dil.id, status: "ACTIVE", sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
    orderBy: { code: "desc" },
    select: { id: true, code: true, barcode: true },
  })).slice(0, 6);
  bcuBin = await db.bin.findFirstOrThrow({
    where: { warehouseId: bcu.id, status: "ACTIVE", sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
    orderBy: { code: "desc" },
    select: { id: true, code: true },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

// ── allocation ───────────────────────────────────────────────────────────────

describe("FEFO / FIFO allocation", () => {
  it("reserves the lot that expires first, records the allocation, and releases it again", async () => {
    const item = sku["HOU-SOA-100"]!;
    const binA = dilBins[0]!;
    const binB = dilBins[1]!;
    const late = await newBatch(item.id, { expiryDays: 400, receivedDaysAgo: 60 });
    const soon = await newBatch(item.id, { expiryDays: 25, receivedDaysAgo: 5 });
    await stockUp({ warehouseId: dil.id, binId: binA.id, skuId: item.id, batchId: late.id, qty: 10 });
    await stockUp({ warehouseId: dil.id, binId: binB.id, skuId: item.id, batchId: soon.id, qty: 4 });

    const line = await newOrderLine(item.id, 6);
    const result = await db.$transaction((tx) => allocateStock(tx, { warehouseId: dil.id, skuId: item.id, qty: 6, salesOrderLineId: line.id, strategy: "FEFO" }));

    // 4 from the lot that expires in 25 days (although it arrived last), then 2 from the other.
    expect(result.lines.map((l) => [l.batchId, l.qty])).toEqual([[soon.id, 4], [late.id, 2]]);
    expect(result.shortfall).toBe(0);
    expect((await db.stockBalance.findFirstOrThrow({ where: { binId: binB.id, skuId: item.id, batchId: soon.id } })).qtyAllocated.toNumber()).toBe(4);
    expect((await db.salesOrderLine.findUniqueOrThrow({ where: { id: line.id } })).qtyAllocated.toNumber()).toBe(6);
    expect(await db.stockAllocation.count({ where: { salesOrderLineId: line.id, status: "ACTIVE" } })).toBe(2);

    const released = await db.$transaction((tx) => releaseAllocations(tx, { salesOrderLineId: line.id }));
    expect(released).toBe(6);
    expect((await db.stockBalance.findFirstOrThrow({ where: { binId: binB.id, skuId: item.id, batchId: soon.id } })).qtyAllocated.toNumber()).toBe(0);
    expect((await db.salesOrderLine.findUniqueOrThrow({ where: { id: line.id } })).qtyAllocated.toNumber()).toBe(0);
  });

  it("never hands out the same unit twice under concurrent orders", async () => {
    const item = sku["HOU-TPR-12"]!;
    const bin = dilBins[2]!;
    const batch = await newBatch(item.id, { expiryDays: 90 });
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: batch.id, qty: 5 });

    const lines = await Promise.all(Array.from({ length: 8 }, () => newOrderLine(item.id, 1)));
    const results = await Promise.all(
      lines.map((line) => db.$transaction((tx) => allocateStock(tx, { warehouseId: dil.id, skuId: item.id, qty: 1, salesOrderLineId: line.id, strategy: "FEFO" }))),
    );

    expect(results.reduce((sum, r) => sum + r.allocated, 0)).toBe(5);
    expect(results.reduce((sum, r) => sum + r.shortfall, 0)).toBe(3);
    const balance = await db.stockBalance.findFirstOrThrow({ where: { binId: bin.id, skuId: item.id, batchId: batch.id } });
    expect(balance.qtyAllocated.toNumber()).toBe(5);
    expect(balance.qtyOnHand.toNumber()).toBe(5);
  });

  it("skips expired, blocked and quarantined stock", async () => {
    const item = sku["HOU-SOA-100"]!;
    const bin = dilBins[3]!;
    const expired = await newBatch(item.id, { expiryDays: -2 });
    const blocked = await newBatch(item.id, { expiryDays: 200 });
    await db.batch.update({ where: { id: blocked.id }, data: { status: "BLOCKED" } });
    const good = await newBatch(item.id, { expiryDays: 300 });
    for (const batch of [expired, blocked, good]) await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: batch.id, qty: 3 });
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: good.id, qty: 9, status: "QUARANTINE" });

    const line = await newOrderLine(item.id, 100);
    const result = await db.$transaction((tx) => allocateStock(tx, { warehouseId: dil.id, skuId: item.id, qty: 100, salesOrderLineId: line.id, strategy: "FEFO" }));
    expect(result.lines.filter((l) => [expired.id, blocked.id].includes(l.batchId))).toEqual([]);
    expect(result.lines.find((l) => l.batchId === good.id)?.qty).toBe(3);
    await db.$transaction((tx) => releaseAllocations(tx, { salesOrderLineId: line.id }));
  });
});

// ── transfers ────────────────────────────────────────────────────────────────

describe("inter-warehouse transfers", () => {
  it("runs request → approve → ship → receive, moving stock and value from one warehouse to the other", async () => {
    const item = sku["GRO-SUG-1K"]!;
    const olderLot = await newBatch(item.id, { receivedDaysAgo: 40 });
    const newerLot = await newBatch(item.id, { receivedDaysAgo: 3 });
    await stockUp({ warehouseId: dil.id, binId: dilBins[4]!.id, skuId: item.id, batchId: olderLot.id, qty: 20, unitCost: "1.0000" });
    await stockUp({ warehouseId: dil.id, binId: dilBins[5]!.id, skuId: item.id, batchId: newerLot.id, qty: 30, unitCost: "1.2000" });
    const dilBefore = await valuationOf(dil.id, item.id);
    const bcuBefore = await valuationOf(bcu.id, item.id);

    const { id, transferNumber } = await createTransfer(controller, {
      fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: "test", submit: false, lines: [{ skuId: item.id, qty: 25 }],
    });
    expect(transferNumber).toMatch(/^TR-DIL-\d{4}-\d{5}$/);
    await rejects(approveTransfer(manager, id), "invalidState"); // still a draft
    await requestTransfer(controller, id);
    await rejects(approveTransfer(controller, id), "forbidden"); // approval is the manager's
    await rejects(shipTransfer(controller, id), "invalidState"); // not approved yet
    await approveTransfer(manager, id);

    const shipped = await shipTransfer(controller, id);
    expect(shipped.units).toBe(25);
    // FIFO: the older lot's 20 first, then 5 from the newer one: the single line became two.
    const lines = await db.stockTransferLine.findMany({ where: { transferId: id }, orderBy: { lineNo: "asc" } });
    expect(lines.map((l) => [l.batchId, l.qtyShipped.toNumber()])).toEqual([[olderLot.id, 20], [newerLot.id, 5]]);
    expect(await onHand(dilBins[4]!.id, item.id, olderLot.id)).toBe(0);
    expect(await onHand(dilBins[5]!.id, item.id, newerLot.id)).toBe(25);
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id } })).status).toBe("IN_TRANSIT");

    // In transit: gone from DIL's books, not yet on BCU's.
    const dilMid = await valuationOf(dil.id, item.id);
    expect(dilBefore!.qtyOnHand.sub(dilMid!.qtyOnHand).toNumber()).toBe(25);
    expect((await valuationOf(bcu.id, item.id))?.qtyOnHand.toNumber() ?? 0).toBe(bcuBefore?.qtyOnHand.toNumber() ?? 0);

    // Wrong people and wrong places are refused; nothing is booked by a failed attempt.
    await rejects(receiveTransfer(controller, id, [{ lineId: lines[0]!.id, qty: 20, binCode: bcuBin.code }]), "forbidden"); // controller has no BCU access
    await rejects(receiveTransfer(manager, id, [{ lineId: lines[0]!.id, qty: 21, binCode: bcuBin.code }]), "transferOverReceipt");
    await rejects(receiveTransfer(manager, id, [{ lineId: lines[0]!.id, qty: 5, binCode: "NOPE-1" }]), "binNotFound");
    await rejects(receiveTransfer(manager, id, [{ lineId: lines[0]!.id, qty: 5, binCode: "QRN-01" }]), "binWrongZone");

    // Receive in two goes.
    const first = await receiveTransfer(manager, id, [{ lineId: lines[0]!.id, qty: 20, binCode: bcuBin.code }]);
    expect(first.status).toBe("PARTIALLY_RECEIVED");
    const second = await receiveTransfer(manager, id, [{ lineId: lines[1]!.id, qty: 5, binCode: bcuBin.code }]);
    expect(second.status).toBe("RECEIVED");
    await rejects(receiveTransfer(manager, id, [{ lineId: lines[1]!.id, qty: 1, binCode: bcuBin.code }]), "invalidState");

    expect(await onHand(bcuBin.id, item.id, olderLot.id)).toBe(20);
    expect(await onHand(bcuBin.id, item.id, newerLot.id)).toBe(5);
    // The value that left DIL is exactly the value that arrived in BCU (cost carried, not re-priced).
    const dilAfter = await valuationOf(dil.id, item.id);
    const bcuAfter = await valuationOf(bcu.id, item.id);
    const left = dilBefore!.totalValue.sub(dilAfter!.totalValue).toNumber();
    const arrived = bcuAfter!.totalValue.sub(bcuBefore?.totalValue ?? 0).toNumber();
    expect(left).toBeCloseTo(20 * 1 + 5 * 1.2, 2);
    expect(arrived).toBeCloseTo(left, 2);

    const events = await db.outboxEvent.findMany({ where: { aggregateId: id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.eventType)).toEqual(["transfer.shipped", "transfer.received", "transfer.received"]);
    const ledger = await db.stockLedger.groupBy({ by: ["movementType"], where: { referenceId: id }, _sum: { qtyChange: true } });
    expect(Object.fromEntries(ledger.map((l) => [l.movementType, l._sum.qtyChange?.toNumber()]))).toEqual({ TRANSFER_OUT: -25, TRANSFER_IN: 25 });
  });

  it("books on arrival exactly the value that left, however the receipt is split", async () => {
    const item = sku["HOU-TPR-12"]!;
    await stockUp({ warehouseId: dil.id, binId: dilBins[2]!.id, skuId: item.id, batchId: item.defaultBatchId, qty: 50, unitCost: "1.0000" });
    await stockUp({ warehouseId: dil.id, binId: dilBins[2]!.id, skuId: item.id, batchId: item.defaultBatchId, qty: 100, unitCost: "1.1111" });
    const dilBefore = await valuationOf(dil.id, item.id);
    const bcuBefore = await valuationOf(bcu.id, item.id);

    const { id } = await createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: true, lines: [{ skuId: item.id, qty: 120 }] });
    await approveTransfer(manager, id);
    await shipTransfer(manager, id);
    const [line] = await db.stockTransferLine.findMany({ where: { transferId: id } });
    await receiveTransfer(manager, id, [{ lineId: line!.id, qty: 37, binCode: bcuBin.code }]);
    await receiveTransfer(manager, id, [{ lineId: line!.id, qty: 83, binCode: bcuBin.code }]);

    const left = dilBefore!.totalValue.sub((await valuationOf(dil.id, item.id))!.totalValue);
    const arrived = (await valuationOf(bcu.id, item.id))!.totalValue.sub(bcuBefore?.totalValue ?? 0);
    expect(arrived.toString()).toBe(left.toString());
    const ledger = await db.stockLedger.groupBy({ by: ["movementType"], where: { referenceId: id }, _sum: { valueChange: true } });
    const byType = Object.fromEntries(ledger.map((l) => [l.movementType, l._sum.valueChange]));
    expect(byType.TRANSFER_IN!.add(byType.TRANSFER_OUT!).toString()).toBe("0");
  });

  it("refuses to ship more than is available, ships nothing, and lets the manager cancel", async () => {
    const item = sku["GRO-SUG-1K"]!;
    const { id } = await createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: true, lines: [{ skuId: item.id, qty: 100_000 }] });
    await approveTransfer(manager, id);
    await rejects(shipTransfer(manager, id), "transferShortage");
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id } })).status).toBe("APPROVED");
    expect(await db.stockLedger.count({ where: { referenceId: id } })).toBe(0);
    await cancelTransfer(manager, id);
    await rejects(shipTransfer(manager, id), "invalidState");
  });

  it("validates what can be asked for", async () => {
    const item = sku["GRO-SUG-1K"]!;
    const line = { skuId: item.id, qty: 1 };
    await rejects(createTransfer(operator, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: false, lines: [line] }), "forbidden");
    await rejects(createTransfer(outsider, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: false, lines: [line] }), "forbidden");
    await rejects(createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: dil.id, notes: null, submit: false, lines: [line] }), "transferSameWarehouse");
    await rejects(createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: false, lines: [] }), "transferNeedsLines");
    await rejects(createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: false, lines: [{ skuId: item.id, qty: 0.0001 }] }), "invalidQuantity");
    await rejects(createTransfer(manager, { fromWarehouseId: dil.id, toWarehouseId: bcu.id, notes: null, submit: false, lines: [{ skuId: sku["ELE-CHG-C20"]!.id, qty: 1 }] }), "transferSerialUnsupported");
  });
});

// ── cycle counts ─────────────────────────────────────────────────────────────

describe("cycle counts", () => {
  it("counts blind, sends a line back for recount, and adjusts by the variance AT THE TIME OF THE COUNT", async () => {
    const item = sku["ELE-LED-9W"]!;
    const bin = dilBins[0]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 40, unitCost: "2.0000" });
    const valuationBefore = await valuationOf(dil.id, item.id);
    const onHandBefore = await onHand(bin.id, item.id, item.defaultBatchId);

    await rejects(createCount(operator, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [bin.code] }), "forbidden");
    const { id, countNumber, lines } = await createCount(controller, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: "spot", binCodes: [bin.code] });
    expect(countNumber).toMatch(/^SC-DIL-\d{4}-\d{5}$/);
    const countLines = await db.stockCountLine.findMany({ where: { stockCountId: id, skuId: item.id } });
    expect(lines).toBeGreaterThanOrEqual(1);
    const line = countLines[0]!;
    expect(line.snapshotQty.toNumber()).toBe(onHandBefore);

    await rejects(submitCount(operator, id), "countIncomplete"); // not everything counted
    await rejects(approveCount(controller, id), "forbidden"); // the controller may count and manage, not approve
    await rejects(approveCount(manager, id), "invalidState"); // and nothing can be approved before it is submitted
    // Count every line as expected, except ours: three short.
    for (const l of await db.stockCountLine.findMany({ where: { stockCountId: id } })) {
      await saveCountLine(operator, { countId: id, lineId: l.id, qty: l.id === line.id ? onHandBefore - 3 : l.snapshotQty.toNumber() });
    }
    await submitCount(operator, id);
    await rejects(saveCountLine(operator, { countId: id, lineId: line.id, qty: 1 }), "countNotOpen"); // frozen once submitted
    await rejects(approveCount(operator, id), "forbidden");

    // The approver doubts the number: the count reopens and the counter checks again.
    await requestRecount(manager, id, [line.id]);
    expect((await db.stockCount.findUniqueOrThrow({ where: { id } })).status).toBe("IN_PROGRESS");
    await rejects(submitCount(operator, id), "countIncomplete");
    await saveCountLine(operator, { countId: id, lineId: line.id, qty: onHandBefore - 3 });
    await submitCount(operator, id);
    expect((await db.stockCountLine.findUniqueOrThrow({ where: { id: line.id } })).recountCount).toBe(1);

    // After the count (but before approval) five units are legitimately picked from the shelf.
    await db.$transaction(async (tx) => {
      await postMovement(tx, {
        warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, status: "AVAILABLE", qty: -5,
        type: "PICK", referenceType: "MANUAL",
      });
    });

    const result = await approveCount(manager, id);
    expect(result.adjusted).toBe(1);
    // The shelf lost 5 (the movement) and 3 (the variance): 40 → 32. NOT 40 → 35 → 35 − (37 − 35)...
    expect(await onHand(bin.id, item.id, item.defaultBatchId)).toBe(onHandBefore - 5 - 3);

    const done = await db.stockCountLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(done.status).toBe("VERIFIED");
    expect(done.systemQtyAtApproval?.toNumber()).toBe(onHandBefore);
    expect(done.varianceQty?.toNumber()).toBe(-3);
    expect(done.varianceValue?.toNumber()).toBeCloseTo(-6, 2); // 3 units at 2.00

    const adjustment = await db.stockLedger.findFirstOrThrow({ where: { referenceType: "STOCK_COUNT", referenceId: id, skuId: item.id } });
    expect(adjustment).toMatchObject({ movementType: "ADJUSTMENT_OUT", reason: "COUNT_VARIANCE" });
    expect(adjustment.qtyChange.toNumber()).toBe(-3);

    const valuationAfter = await valuationOf(dil.id, item.id);
    // Only the 3-unit variance went through valuation (the 5 taken by hand above bypassed it on purpose).
    expect(valuationBefore!.qtyOnHand.sub(valuationAfter!.qtyOnHand).toNumber()).toBe(3);
  });

  it("books gains at the average cost, finds unlisted stock, and posts one balanced journal", async () => {
    const item = sku["ELE-LED-9W"]!;
    const extra = sku["HOU-SOA-100"]!;
    const bin = dilBins[1]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "3.0000" });

    const { id } = await createCount(manager, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: false, scheduledFor: null, notes: null, binCodes: [bin.code] });
    const lines = await db.stockCountLine.findMany({ where: { stockCountId: id } });
    for (const l of lines) await saveCountLine(manager, { countId: id, lineId: l.id, qty: l.skuId === item.id ? l.snapshotQty.toNumber() + 2 : l.snapshotQty.toNumber() });
    // A SKU the system has nowhere in this bin, found on the shelf.
    await addUnlistedCountLine(manager, { countId: id, binCode: bin.code, skuCode: extra.code, batchNo: null, qty: 4 });
    await rejects(addUnlistedCountLine(manager, { countId: id, binCode: bin.code, skuCode: "NOT-A-SKU", batchNo: null, qty: 1 }), "unknownCode");
    await rejects(addUnlistedCountLine(manager, { countId: id, binCode: bin.code, skuCode: sku["ELE-CHG-C20"]!.code, batchNo: null, qty: 1 }), "countSerialUnsupported");
    await submitCount(manager, id);

    const before = await onHand(bin.id, extra.id, extra.defaultBatchId);
    const result = await approveCount(manager, id);
    expect(result.adjusted).toBe(2);
    expect(await onHand(bin.id, extra.id, extra.defaultBatchId)).toBe(before + 4);

    const journal = await db.journalEntry.findFirstOrThrow({ where: { referenceId: id, type: "INVENTORY_ADJUSTMENT" }, include: { lines: true } });
    const debit = journal.lines.reduce((s, l) => s + l.debit.toNumber(), 0);
    const credit = journal.lines.reduce((s, l) => s + l.credit.toNumber(), 0);
    expect(debit).toBeCloseTo(credit, 2);
    expect(debit).toBeGreaterThan(0);
    expect(await db.outboxEvent.count({ where: { aggregateId: id, eventType: "inventory.count_approved" } })).toBe(1);

    await rejects(approveCount(manager, id), "invalidState"); // cannot be approved twice
  });

  it("can be rejected with a reason or cancelled while open, and refuses empty or unknown targets", async () => {
    const item = sku["ELE-LED-9W"]!;
    const bin = dilBins[2]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 6 });

    const a = await createCount(controller, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [bin.code] });
    for (const l of await db.stockCountLine.findMany({ where: { stockCountId: a.id } })) await saveCountLine(operator, { countId: a.id, lineId: l.id, qty: 0 });
    await submitCount(operator, a.id);
    await rejects(rejectCount(manager, a.id, "  "), "countReasonRequired");
    await rejectCount(manager, a.id, "Counted the wrong shelf");
    expect(await db.stockCount.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: "REJECTED", rejectionReason: "Counted the wrong shelf" });
    expect(await onHand(bin.id, item.id, item.defaultBatchId)).toBeGreaterThan(0); // a rejected count changes nothing

    const b = await createCount(controller, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [bin.code] });
    await cancelCount(controller, b.id);
    await rejects(saveCountLine(operator, { countId: b.id, lineId: randomUUID(), qty: 1 }), "countNotOpen");

    await rejects(createCount(controller, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: ["NOPE-9"] }), "binNotFound");
    await rejects(createCount(controller, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [] }), "countNeedsBins");
    await rejects(createCount(outsider, { warehouseId: dil.id, type: "FULL", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [] }), "forbidden");
  });

  it("will not write off stock that is already promised to an order", async () => {
    const item = sku["HOU-DET-2K"]!;
    const bin = dilBins[3]!;
    const batch = await newBatch(item.id, { expiryDays: 365 });
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: batch.id, qty: 5 });
    const line = await newOrderLine(item.id, 5);
    await db.$transaction((tx) => allocateStock(tx, { warehouseId: dil.id, skuId: item.id, qty: 5, salesOrderLineId: line.id, strategy: "FEFO" }));

    const { id } = await createCount(manager, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: false, scheduledFor: null, notes: null, binCodes: [bin.code] });
    for (const l of await db.stockCountLine.findMany({ where: { stockCountId: id } })) {
      await saveCountLine(manager, { countId: id, lineId: l.id, qty: l.batchId === batch.id ? 2 : l.snapshotQty.toNumber() });
    }
    await submitCount(manager, id);
    await rejects(approveCount(manager, id), "countVarianceAllocated");
    // Nothing was adjusted and the count is still waiting.
    expect(await onHand(bin.id, item.id, batch.id)).toBe(5);
    expect((await db.stockCount.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING_APPROVAL");
    await db.$transaction((tx) => releaseAllocations(tx, { salesOrderLineId: line.id }));
    await rejectCount(manager, id, "Closed by the test"); // an open count would block later counts of this bin
  });

  it("refuses a second open count over the same bins, and allows one once the first is closed", async () => {
    const item = sku["ELE-LED-9W"]!;
    const bin = dilBins[4]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 8 });
    const spot = { warehouseId: dil.id, type: "SPOT" as const, zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [bin.code] };

    const first = await createCount(manager, spot);
    await rejects(createCount(controller, spot), "countOverlap");
    await rejects(createCount(manager, { ...spot, binCodes: [dilBins[5]!.code, bin.code] }), "countOverlap");
    await cancelCount(manager, first.id);
    const again = await createCount(manager, spot);
    await cancelCount(manager, again.id);
  });

  it("does not write off twice a shortfall that a manual adjustment already corrected", async () => {
    const item = sku["HOU-TPR-12"]!;
    const bin = dilBins[5]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10 });
    const before = await onHand(bin.id, item.id, item.defaultBatchId);

    const { id } = await createCount(manager, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: true, scheduledFor: null, notes: null, binCodes: [bin.code] });
    for (const l of await db.stockCountLine.findMany({ where: { stockCountId: id } })) {
      await saveCountLine(manager, { countId: id, lineId: l.id, qty: l.skuId === item.id ? before - 2 : l.snapshotQty.toNumber() });
    }
    await submitCount(manager, id);
    // While the count waits for approval someone writes the two missing units off by hand.
    await db.$transaction(async (tx) => {
      await postMovement(tx, {
        warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, status: "AVAILABLE", qty: -2,
        type: "ADJUSTMENT_OUT", reason: "OTHER", referenceType: "MANUAL",
      });
    });

    const result = await approveCount(manager, id);
    expect(result.adjusted).toBe(0); // the books already match the shelf
    expect(await onHand(bin.id, item.id, item.defaultBatchId)).toBe(before - 2);
  });

  it("keeps the moment a line was counted when the same number is saved again", async () => {
    const item = sku["ELE-LED-9W"]!;
    const bin = dilBins[3]!;
    await stockUp({ warehouseId: dil.id, binId: bin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 3 });
    const { id } = await createCount(manager, { warehouseId: dil.id, type: "SPOT", zoneId: null, isBlind: false, scheduledFor: null, notes: null, binCodes: [bin.code] });
    const line = (await db.stockCountLine.findMany({ where: { stockCountId: id, skuId: item.id } }))[0]!;
    await saveCountLine(manager, { countId: id, lineId: line.id, qty: line.snapshotQty.toNumber() });
    const first = (await db.stockCountLine.findUniqueOrThrow({ where: { id: line.id } })).countedAt!;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await saveCountLine(manager, { countId: id, lineId: line.id, qty: line.snapshotQty.toNumber() });
    expect((await db.stockCountLine.findUniqueOrThrow({ where: { id: line.id } })).countedAt!.getTime()).toBe(first.getTime());
    await cancelCount(manager, id);
  });
});
