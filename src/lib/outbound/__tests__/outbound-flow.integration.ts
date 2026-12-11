/**
 * Phase 5 against a real PostgreSQL: order entry and reservation, wave planning with a walking route, scan-verified
 * picking (including short picks and concurrent pickers), packing verification, labels, manifests and the courier
 * handover that finally moves stock out of the books, plus the returns (RMA) flow with its stock and journals.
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
import { allocateOrder, cancelOrder, closeOrderShort, createSalesOrder, type CreateOrderInput } from "../orders";
import { closePackage, openPackage, removePackItem, scanPackItem } from "../packing";
import { cancelWave, claimNextTask, confirmPick, createWave, releaseWave, startTask } from "../picking";
import { authorizeRma, createRma, decideRma, inspectRma, receiveRma, rejectRma } from "../returns";
import { addShipmentToManifest, cancelShipment, closeManifest, createManifest, createShipment, handOverManifest, removeShipmentFromManifest, reopenManifest } from "../shipping";

const db = getDb();

let manager: Actor;
let operator1: Actor;
let operator2: Actor;
let auditor: Actor;
let outsider: Actor;
let dil: { id: string; code: string };
let channelId: string;
let courierId: string;
let stagingId: string;
let returnsBinId: string;
let shelves: { id: string; code: string; pickSequence: number }[] = [];
const sku: Record<string, { id: string; code: string; defaultBatchId: string }> = {};

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DomainError ${code}`).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
}

/** Put a fresh lot on a shelf the legitimate way (valuation receipt + ledger movement). The lot is the oldest and the first to expire, so allocation prefers it. */
async function stockUp(code: string, binId: string, qty: number, unitCost = "2.0000", expiryDays = 200) {
  const item = sku[code]!;
  const batch = await db.batch.create({
    data: { skuId: item.id, batchNo: `OB-${randomUUID().slice(0, 8)}`, expiryDate: dateOnlyFromToday(expiryDays), receivedAt: new Date(Date.now() - 4000 * 86_400_000) },
  });
  await db.$transaction(async (tx) => {
    const row = await tx.sku.findUniqueOrThrow({ where: { id: item.id } });
    await valuationReceive(tx, { warehouseId: dil.id, skuId: item.id, method: row.costingMethod, batchId: batch.id, qty, unitCost, receivedAt: new Date() });
    await postMovement(tx, {
      warehouseId: dil.id, binId, skuId: item.id, batchId: batch.id, status: "AVAILABLE", qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost,
    });
  });
  return batch;
}

const onHand = async (binId: string, skuId: string, batchId?: string, status: "AVAILABLE" | "PENDING_QC" | "ON_HOLD" = "AVAILABLE") =>
  (await db.stockBalance.aggregate({ where: { binId, skuId, status, ...(batchId ? { batchId } : {}) }, _sum: { qtyOnHand: true } }))._sum.qtyOnHand?.toNumber() ?? 0;
const allocatedOn = async (binId: string, skuId: string, batchId: string) =>
  (await db.stockBalance.aggregate({ where: { binId, skuId, batchId, status: "AVAILABLE" }, _sum: { qtyAllocated: true } }))._sum.qtyAllocated?.toNumber() ?? 0;

function orderInput(lines: { code: string; qty: number }[], over: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    salesChannelId: channelId, externalOrderId: `EXT-${randomUUID().slice(0, 10)}`, warehouseId: dil.id, priority: "NORMAL",
    customerName: "Test Customer", customerEmail: "customer@example.test", shipToName: "Test Customer", shipToLine1: "Rua de Teste 1", shipToCity: "Dili", preferredCourierId: courierId,
    shippingFee: 2.5, lines: lines.map((l) => ({ skuId: sku[l.code]!.id, qty: l.qty })), allocate: true, ...over,
  };
}

/** Wave exactly these orders, release, and return the tasks in route order. */
async function waveFor(orderIds: string[]) {
  const wave = await createWave(manager, { warehouseId: dil.id, strategy: "WAVE", orderIds });
  await releaseWave(manager, wave.id);
  const tasks = await db.pickTask.findMany({ where: { waveId: wave.id }, orderBy: { routeSequence: "asc" }, include: { bin: true, sku: true } });
  return { wave, tasks };
}

const pick = (actor: Actor, task: { id: string; bin: { code: string }; sku: { code: string }; qtyToPick: { toNumber(): number } }, qty = task.qtyToPick.toNumber(), serialNos?: string[]) =>
  confirmPick(actor, { taskId: task.id, binCode: task.bin.code, itemCode: task.sku.code, qty, serialNos });

/** Pack every picked unit of an order in one carton and label it. */
async function packAndLabel(orderId: string) {
  const pkg = await openPackage(operator1, orderId);
  const lines = await db.salesOrderLine.findMany({ where: { salesOrderId: orderId }, include: { sku: true } });
  for (const line of lines) {
    const need = line.qtyPicked.sub(line.qtyPacked).toNumber();
    if (need <= 0) continue;
    if (line.sku.trackingType === "SERIAL") {
      const units = await db.serialNumber.findMany({ where: { salesOrderLineId: line.id, status: "ALLOCATED" }, orderBy: { serialNo: "asc" } });
      for (const unit of units) await scanPackItem(operator1, { packageId: pkg.id, code: line.sku.code, serialNo: unit.serialNo });
    } else {
      await scanPackItem(operator1, { packageId: pkg.id, code: line.sku.code, qty: need });
    }
  }
  await closePackage(operator1, { packageId: pkg.id, weightKg: 1.25, lengthCm: 30, widthCm: 20, heightCm: 10 });
  return createShipment(operator1, { orderId, courierId });
}

async function handOver(awbs: string[], manifestId: string) {
  await closeManifest(operator1, manifestId);
  return handOverManifest(operator1, { manifestId, scannedAwbs: awbs, driverName: "Eduardo Gomes", vehiclePlate: "TL-1234-A", receivedByName: "Courier Rep" });
}

beforeAll(async () => {
  [manager, operator1, operator2, auditor] = [await actorFor("manager@wms.local"), await actorFor("operator1@wms.local"), await actorFor("operator2@wms.local"), await actorFor("auditor@wms.local")];
  outsider = { ...operator1, role: "WAREHOUSE_MANAGER", warehouseIds: [], allWarehouses: false };
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  channelId = (await db.salesChannel.findFirstOrThrow({ where: { code: "MKT-TL" } })).id;
  courierId = (await db.courier.findFirstOrThrow({ where: { code: "DILI-EXP" } })).id;
  stagingId = (await db.bin.findFirstOrThrow({ where: { warehouseId: dil.id, zone: { type: "STAGING" } }, orderBy: { code: "asc" } })).id;
  returnsBinId = (await db.bin.findFirstOrThrow({ where: { warehouseId: dil.id, zone: { type: "RETURNS" } }, orderBy: { code: "asc" } })).id;
  for (const code of ["PCA-SHA-200", "PCA-TPA-100", "PHA-PAR-500", "PHA-ORS-SAC", "GRO-NDL-70", "ELE-CHG-C20"]) {
    const row = await db.sku.findFirstOrThrow({ where: { code }, select: { id: true, code: true } });
    sku[code] = { ...row, defaultBatchId: (await db.batch.findFirstOrThrow({ where: { skuId: row.id, isDefault: true }, select: { id: true } })).id };
  }
  // Shelves of my own at the far end of the walking route, so these tests never share a bin (or its capacity) with the
  // other suites that run against the same database.
  const zone = await db.zone.upsert({
    where: { warehouseId_code: { warehouseId: dil.id, code: "OBT" } },
    create: { warehouseId: dil.id, code: "OBT", name: "Outbound test shelves", type: "STORAGE" },
    update: {},
  });
  for (let i = 1; i <= 12; i++) {
    const code = `OBT-${String(i).padStart(2, "0")}`;
    await db.bin.upsert({
      where: { warehouseId_code: { warehouseId: dil.id, code } },
      create: { warehouseId: dil.id, zoneId: zone.id, code, pickSequence: 9000 + i * 10, sizeClass: "LARGE" },
      update: {},
    });
  }
  shelves = await db.bin.findMany({ where: { zoneId: zone.id }, orderBy: { pickSequence: "asc" }, select: { id: true, code: true, pickSequence: true } });
});

afterAll(async () => {
  await db.$disconnect();
});

// ── the whole outbound chain ─────────────────────────────────────────────────

describe("order → wave → pick → pack → label → manifest → handover", () => {
  it("runs the full chain, walks the route, verifies every scan and only then moves stock out of the books", async () => {
    const [far, near] = [shelves[5]!, shelves[1]!]; // `near` comes first on the walking route
    const shampoo = await stockUp("PCA-SHA-200", far.id, 30);
    const paste = await stockUp("PCA-TPA-100", near.id, 30);
    const valueBefore = (code: string) => db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: sku[code]!.id } } });
    const shampooBefore = await valueBefore("PCA-SHA-200");

    const { id: orderId, orderNumber, allocated } = await createSalesOrder(manager, orderInput([{ code: "PCA-SHA-200", qty: 6 }, { code: "PCA-TPA-100", qty: 4 }]));
    expect(allocated).toBe(true);
    expect(orderNumber).toMatch(/^SO-\d{4}-\d{5}$/);
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("ALLOCATED");
    expect(await allocatedOn(far.id, sku["PCA-SHA-200"]!.id, shampoo.id)).toBe(6);

    // The channel promise sets the SLA clock.
    const order = await db.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { salesChannel: true } });
    expect(order.slaDueAt.getTime() - order.orderedAt.getTime()).toBe(order.salesChannel.slaHours * 3_600_000);

    // Permissions: pickers cannot plan waves; the auditor cannot touch anything; outsiders see nothing.
    await rejects(createWave(operator1, { warehouseId: dil.id, strategy: "WAVE", orderIds: [orderId] }), "forbidden");
    await rejects(createWave(outsider, { warehouseId: dil.id, strategy: "WAVE", orderIds: [orderId] }), "forbidden");
    await rejects(claimNextTask(auditor, dil.id), "forbidden");

    // One wave, one walk: the shelf that is earlier on the route is visited first whatever the order lines say.
    const { tasks } = await waveFor([orderId]);
    expect(tasks.map((t) => t.bin.code)).toEqual([near.code, far.code]);
    expect(tasks.map((t) => t.routeSequence)).toEqual([1, 2]);
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PICKING");
    await rejects(createWave(manager, { warehouseId: dil.id, strategy: "WAVE", orderIds: [orderId] }), "waveOrderNotReady"); // already has tasks

    // Wrong scans never move stock.
    const [first, second] = tasks as [(typeof tasks)[number], (typeof tasks)[number]];
    await rejects(confirmPick(operator1, { taskId: first.id, binCode: far.code, itemCode: first.sku.code, qty: 4 }), "pickWrongBin");
    await rejects(confirmPick(operator1, { taskId: first.id, binCode: near.code, itemCode: second.sku.code, qty: 4 }), "pickWrongItem");
    await rejects(confirmPick(operator1, { taskId: first.id, binCode: near.code, itemCode: first.sku.code, qty: 5 }), "pickTooMany");
    await rejects(confirmPick(operator1, { taskId: first.id, binCode: near.code, itemCode: first.sku.code, qty: 4, serialNos: ["X"] }), "pickSerialNotTracked");
    expect(await onHand(near.id, sku["PCA-TPA-100"]!.id, paste.id)).toBe(30);

    // Two pickers claiming at the same time never get the same task, and a task belongs to whoever took it.
    await startTask(operator1, first.id);
    await rejects(startTask(operator2, first.id), "taskAssignedToOther");
    await rejects(pick(operator2, first), "taskAssignedToOther");
    expect((await claimNextTask(operator1, dil.id))?.taskId).toBe(first.id); // my unfinished task first

    const done = await pick(operator1, first);
    expect(done).toMatchObject({ short: 0, orderStatus: "PICKING" });
    expect(await onHand(near.id, sku["PCA-TPA-100"]!.id, paste.id)).toBe(26);
    expect(await onHand(stagingId, sku["PCA-TPA-100"]!.id, paste.id)).toBe(4);
    expect(await allocatedOn(near.id, sku["PCA-TPA-100"]!.id, paste.id)).toBe(0); // the reservation was consumed, not left behind
    await rejects(pick(operator1, first), "invalidState"); // a task is picked once

    const next = await claimNextTask(manager, dil.id); // a second picker takes the next stop on the route
    expect(next?.taskId).toBe(second.id);
    expect(await pick(manager, second)).toMatchObject({ short: 0, orderStatus: "PICKED" });
    expect((await db.pickWave.findUniqueOrThrow({ where: { id: first.waveId! } })).status).toBe("COMPLETED");
    expect(await db.laborLog.count({ where: { referenceId: { in: [first.id, second.id] }, activity: "PICKING" } })).toBe(2);

    // Packing: only what the order picked, never more, serial rules aside.
    await rejects(openPackage(operator1, (await createSalesOrder(manager, orderInput([{ code: "PCA-TPA-100", qty: 1 }], { allocate: false }))).id), "packOrderNotReady");
    const pkg = await openPackage(operator1, orderId);
    expect((await openPackage(operator1, orderId)).id).toBe(pkg.id); // the open carton is reused
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: "NO-SUCH-CODE" }), "unknownCode");
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: sku["PHA-PAR-500"]!.code }), "packItemNotInOrder");
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: sku["PCA-SHA-200"]!.code, qty: 7 }), "packOverScan");
    await rejects(closePackage(operator1, { packageId: pkg.id }), "packageEmpty");
    await scanPackItem(operator1, { packageId: pkg.id, code: sku["PCA-SHA-200"]!.code, qty: 6 });
    const item = await db.packageItem.findFirstOrThrow({ where: { packageId: pkg.id } });
    await removePackItem(operator1, item.id); // a mistaken scan is undone …
    expect((await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId, skuId: sku["PCA-SHA-200"]!.id } })).qtyPacked.toNumber()).toBe(0);
    await scanPackItem(operator1, { packageId: pkg.id, code: sku["PCA-SHA-200"]!.code, qty: 6 }); // … and redone
    expect(await closePackage(operator1, { packageId: pkg.id })).toEqual({ orderPacked: false }); // the paste is still unpacked
    await rejects(closePackage(operator1, { packageId: pkg.id }), "packageClosed");
    const second2 = await openPackage(operator1, orderId);
    await scanPackItem(operator1, { packageId: second2.id, code: sku["PCA-TPA-100"]!.code, qty: 4 });
    await rejects(closePackage(operator1, { packageId: second2.id, weightKg: -1 }), "packInvalidMeasure");
    expect(await closePackage(operator1, { packageId: second2.id, weightKg: 0.5, lengthCm: 10, widthCm: 10, heightCm: 10 })).toEqual({ orderPacked: true });
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PACKED");

    // Label and manifest.
    await rejects(createShipment(auditor, { orderId, courierId }), "forbidden");
    const shipment = await createShipment(operator1, { orderId, courierId, serviceLevel: "STANDARD" });
    expect(shipment.awbNumber).toMatch(/^AWB-DILI-EXP-\d{4}-\d{7}$/);
    await rejects(createShipment(operator1, { orderId, courierId }), "shipAlreadyLabelled"); // one live label per order
    const manifest = await createManifest(operator1, { warehouseId: dil.id, courierId });
    const otherCourier = await db.courier.findFirstOrThrow({ where: { code: "ISL-CARGO" } });
    const wrongManifest = await createManifest(operator1, { warehouseId: dil.id, courierId: otherCourier.id });
    await rejects(addShipmentToManifest(operator1, wrongManifest.id, shipment.awbNumber), "awbWrongCourier");
    await rejects(addShipmentToManifest(operator1, manifest.id, "AWB-NOPE"), "awbUnknown");
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber.toLowerCase()); // scanners differ in case
    await rejects(addShipmentToManifest(operator1, manifest.id, shipment.awbNumber), "awbAlreadyOnManifest");
    await rejects(cancelShipment(operator1, shipment.id), "invalidState"); // on a manifest: too late to withdraw
    await rejects(handOverManifest(operator1, { manifestId: manifest.id, scannedAwbs: [shipment.awbNumber], driverName: "D", receivedByName: "R" }), "manifestNotClosed");
    await closeManifest(operator1, manifest.id);
    await closeManifest(operator1, wrongManifest.id).catch(() => undefined);

    // Handover: the parcels scanned must be exactly the manifest's, and nothing has left the books yet.
    expect(await onHand(stagingId, sku["PCA-SHA-200"]!.id, shampoo.id)).toBe(6);
    await rejects(handOverManifest(operator1, { manifestId: manifest.id, scannedAwbs: [], driverName: "D", receivedByName: "R" }), "manifestScanMismatch");
    await rejects(handOverManifest(operator1, { manifestId: manifest.id, scannedAwbs: [shipment.awbNumber, "AWB-EXTRA"], driverName: "D", receivedByName: "R" }), "manifestScanMismatch");
    await rejects(handOverManifest(operator1, { manifestId: manifest.id, scannedAwbs: [shipment.awbNumber], driverName: "", receivedByName: "R" }), "handoverNamesRequired");
    await rejects(handOverManifest(operator1, { manifestId: manifest.id, scannedAwbs: [shipment.awbNumber], driverName: "D", receivedByName: "R", signatureData: "javascript:alert(1)" }), "signatureInvalid");
    expect(await onHand(stagingId, sku["PCA-SHA-200"]!.id, shampoo.id)).toBe(6);

    const result = await handOverManifest(operator1, {
      manifestId: manifest.id, scannedAwbs: [shipment.awbNumber], driverName: "Eduardo Gomes", vehiclePlate: "TL-1234-A", receivedByName: "Courier Rep",
      signatureData: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(result).toEqual({ shipments: 1, units: 10 });
    await rejects(handOverManifestAgain(manifest.id, shipment.awbNumber), "manifestNotClosed"); // never twice

    // The books: stock gone from staging, valuation down by the exact value, one balanced COGS journal, order SHIPPED.
    expect(await onHand(stagingId, sku["PCA-SHA-200"]!.id, shampoo.id)).toBe(0);
    expect(await onHand(stagingId, sku["PCA-TPA-100"]!.id, paste.id)).toBe(0);
    const shampooAfter = await valueBefore("PCA-SHA-200");
    expect(shampooBefore.qtyOnHand.sub(shampooAfter.qtyOnHand).toNumber()).toBe(6);
    const shipRows = await db.stockLedger.findMany({ where: { referenceType: "SHIPMENT", referenceId: shipment.id, movementType: "SHIP" } });
    expect(shipRows).toHaveLength(2);
    const shippedValue = shipRows.reduce((s, r) => s - (r.valueChange?.toNumber() ?? 0), 0);
    const journal = await db.journalEntry.findFirstOrThrow({ where: { type: "COGS", referenceId: shipment.id }, include: { lines: true } });
    expect(journal.totalAmount.toNumber()).toBeCloseTo(shippedValue, 2);
    expect(journal.lines.reduce((s, l) => s + l.debit.toNumber(), 0)).toBeCloseTo(journal.lines.reduce((s, l) => s + l.credit.toNumber(), 0), 2);
    const shipped = await db.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, shipments: true } });
    expect(shipped.status).toBe("SHIPPED");
    expect(shipped.lines.every((l) => l.qtyShipped.equals(l.qtyOrdered))).toBe(true);
    expect(shipped.shipments[0]).toMatchObject({ status: "HANDED_OVER" });
    expect(await db.outboxEvent.count({ where: { aggregateId: orderId, eventType: { in: ["order.received", "order.shipped"] } } })).toBe(2);
    // A customer channel is never told what the goods cost.
    const shippedEvent = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: orderId, eventType: "order.shipped" } });
    const shippedLines = (shippedEvent.payload as { lines: Record<string, unknown>[] }).lines;
    expect(shippedLines.length).toBeGreaterThan(0);
    expect(shippedLines.every((l) => !("unitCost" in l) && !("cost" in l) && "externalSku" in l && "externalLineId" in l)).toBe(true);
    expect((await db.dispatchManifest.findUniqueOrThrow({ where: { id: manifest.id } })).status).toBe("HANDED_OVER");
    expect(await db.laborLog.count({ where: { referenceId: manifest.id, activity: "SHIPPING" } })).toBe(1);
  });

  async function handOverManifestAgain(manifestId: string, awb: string) {
    return handOverManifest(operator1, { manifestId, scannedAwbs: [awb], driverName: "D", receivedByName: "R" });
  }

  it("handles a short pick: the missing units are un-reserved, the order waits, and short-closing ships what was found", async () => {
    const shelf = shelves[2]!;
    const lot = await stockUp("PHA-PAR-500", shelf.id, 20);
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PHA-PAR-500", qty: 8 }]));
    const { tasks } = await waveFor([orderId]);
    const task = tasks[0]!;
    expect(await allocatedOn(shelf.id, sku["PHA-PAR-500"]!.id, lot.id)).toBe(8);

    const result = await pick(operator1, task, 5); // only 5 of the 8 were on the shelf
    expect(result.short).toBe(3);
    expect(result.orderStatus).toBe("PARTIALLY_ALLOCATED");
    expect(await allocatedOn(shelf.id, sku["PHA-PAR-500"]!.id, lot.id)).toBe(0);
    // The 3 units that were not there are parked as suspect stock, so no reservation run picks this empty shelf again.
    expect(await onHand(shelf.id, sku["PHA-PAR-500"]!.id, lot.id, "ON_HOLD")).toBe(3);
    expect(await onHand(shelf.id, sku["PHA-PAR-500"]!.id, lot.id)).toBe(12);
    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    expect([line.qtyAllocated.toNumber(), line.qtyPicked.toNumber()]).toEqual([5, 5]);
    expect(await db.pickTask.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: "SHORT_PICKED" });
    expect(await db.outboxEvent.count({ where: { aggregateId: task.id, eventType: "pick.short" } })).toBe(1);

    await rejects(openPackage(operator1, orderId), "packOrderNotReady"); // not fully picked
    await closeOrderShort(manager, orderId);
    const closed = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    expect([closed.qtyCancelled.toNumber(), closed.qtyPicked.toNumber()]).toEqual([3, 5]);
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PICKED");

    const shipment = await packAndLabel(orderId);
    const manifest = await createManifest(operator1, { warehouseId: dil.id, courierId });
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber);
    // A closed manifest can be reopened when a parcel turns out not to be ready; parcels can then be taken off it.
    await closeManifest(operator1, manifest.id);
    await rejects(removeShipmentFromManifest(operator1, manifest.id, shipment.id), "manifestNotOpen");
    await reopenManifest(operator1, manifest.id);
    await removeShipmentFromManifest(operator1, manifest.id, shipment.id);
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber);
    expect(await handOver([shipment.awbNumber], manifest.id)).toMatchObject({ units: 5 });
    await rejects(reopenManifest(operator1, manifest.id), "invalidState"); // handed over: final
    expect(await onHand(shelf.id, sku["PHA-PAR-500"]!.id, lot.id)).toBe(12);
    expect(await onHand(stagingId, sku["PHA-PAR-500"]!.id, lot.id)).toBe(0);
  });

  it("cancels an unpicked order and frees its reservation, refuses duplicates and invalid orders, and limits what can be reserved", async () => {
    const shelf = shelves[3]!;
    const lot = await stockUp("PHA-ORS-SAC", shelf.id, 12);
    const input = orderInput([{ code: "PHA-ORS-SAC", qty: 10 }]);
    const { id: orderId } = await createSalesOrder(manager, input);
    expect(await allocatedOn(shelf.id, sku["PHA-ORS-SAC"]!.id, lot.id)).toBe(10);
    await rejects(createSalesOrder(manager, input), "orderDuplicate"); // same channel + external id

    // A huge second order takes every free sack there is (this lot first, it is the oldest) and waits for the rest.
    const waiting = await createSalesOrder(manager, orderInput([{ code: "PHA-ORS-SAC", qty: 100_000 }]));
    const lineOf = async (id: string) => (await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: id } })).qtyAllocated.toNumber();
    const taken = await lineOf(waiting.id);
    expect(taken).toBeGreaterThan(0);
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe("PARTIALLY_ALLOCATED");
    expect((await allocateOrder(manager, waiting.id)).allocated).toBe(0); // nothing new to take: it keeps waiting

    await rejects(createSalesOrder(operator1, orderInput([{ code: "PHA-ORS-SAC", qty: 1 }])), "forbidden");
    await rejects(createSalesOrder(manager, orderInput([])), "orderNeedsLines");
    await rejects(createSalesOrder(manager, orderInput([{ code: "PHA-ORS-SAC", qty: 0 }])), "invalidQuantity");
    await rejects(createSalesOrder(manager, orderInput([{ code: "ELE-CHG-C20", qty: 1.5 }])), "serialQuantityWhole");
    await rejects(cancelOrder(manager, orderId, " "), "orderReasonRequired");

    await cancelOrder(manager, orderId, "Customer cancelled");
    expect(await allocatedOn(shelf.id, sku["PHA-ORS-SAC"]!.id, lot.id)).toBe(2); // only the waiting order's share of this lot is left
    expect(await db.stockAllocation.count({ where: { salesOrderLine: { salesOrderId: orderId }, status: "ACTIVE" } })).toBe(0);
    expect(await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: "CANCELLED", cancelReason: "Customer cancelled" });
    await rejects(cancelOrder(manager, orderId, "again"), "invalidState");

    // The 10 freed sacks go to the waiting order the next time it is tried.
    expect((await allocateOrder(manager, waiting.id)).allocated).toBe(10);
    expect(await lineOf(waiting.id)).toBe(taken + 10);
    await cancelOrder(manager, waiting.id, "Test over"); // gives everything back

    // A wave can be withdrawn while nothing is picked; the reservations stay and the order is ready for the next wave.
    const small = await createSalesOrder(manager, orderInput([{ code: "PHA-ORS-SAC", qty: 3 }]));
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: small.id } })).status).toBe("ALLOCATED");
    const wave = await createWave(manager, { warehouseId: dil.id, strategy: "SINGLE_ORDER", orderIds: [small.id] });
    await cancelWave(manager, wave.id);
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: small.id } })).status).toBe("ALLOCATED");
    expect(await db.pickTask.count({ where: { waveId: wave.id, status: "CANCELLED" } })).toBe(1);
    await cancelOrder(manager, small.id, "Test over");
  });

  it("hands two simultaneous pickers different tasks", async () => {
    const [a, b] = [shelves[8]!, shelves[9]!];
    await stockUp("PHA-PAR-500", a.id, 6);
    await stockUp("PCA-TPA-100", b.id, 6);
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PHA-PAR-500", qty: 2 }, { code: "PCA-TPA-100", qty: 2 }]));
    const { tasks } = await waveFor([orderId]);
    const [one, two] = await Promise.all([claimNextTask(operator1, dil.id), claimNextTask(manager, dil.id)]);
    expect(one && two && one.taskId !== two.taskId).toBe(true);
    expect(new Set([one!.taskId, two!.taskId])).toEqual(new Set(tasks.map((t) => t.id)));
    await cancelWave(manager, tasks[0]!.waveId!);
    await cancelOrder(manager, orderId, "Test over");
  });

  it("lets only one of two simultaneous confirmations of the same task win", async () => {
    const shelf = shelves[4]!;
    const lot = await stockUp("GRO-NDL-70", shelf.id, 40);
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "GRO-NDL-70", qty: 12 }]));
    const { tasks } = await waveFor([orderId]);
    const task = tasks[0]!;
    const results = await Promise.allSettled([pick(manager, task), pick(manager, task)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await onHand(stagingId, sku["GRO-NDL-70"]!.id, lot.id)).toBe(12);
    expect(await onHand(shelf.id, sku["GRO-NDL-70"]!.id, lot.id)).toBe(28);
    const ledger = await db.stockLedger.count({ where: { referenceType: "PICK_TASK", referenceId: task.id } });
    expect(ledger).toBe(2); // one out, one in
  });

  it("never lets a cancel overwrite a pick that is confirmed at the same moment", async () => {
    const shelf = shelves[11]!;
    const lot = await stockUp("PCA-SHA-200", shelf.id, 10, "2.0000", 120);
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PCA-SHA-200", qty: 3 }]));
    const { tasks } = await waveFor([orderId]);
    const results = await Promise.allSettled([cancelOrder(manager, orderId, "race"), pick(manager, tasks[0]!)]);
    const order = await db.salesOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    const staged = await onHand(stagingId, sku["PCA-SHA-200"]!.id, lot.id);
    // Whoever got there first wins completely: either the pick happened (and the cancel was refused) or the cancel
    // happened (and the pick was refused). Never a cancelled order with picked stock in staging.
    if (order.status === "CANCELLED") {
      expect([order.lines[0]!.qtyPicked.toNumber(), staged, await allocatedOn(shelf.id, sku["PCA-SHA-200"]!.id, lot.id)]).toEqual([0, 0, 0]);
    } else {
      expect([order.status, order.lines[0]!.qtyPicked.toNumber(), staged]).toEqual(["PICKED", 3, 3]);
    }
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("refuses to pack a serial unit that was reserved but never picked", async () => {
    const charger = sku["ELE-CHG-C20"]!;
    const [a, b] = [shelves[0]!, shelves[11]!];
    const lotA = await stockUp("ELE-CHG-C20", a.id, 1, "6.0000", 100);
    const lotB = await stockUp("ELE-CHG-C20", b.id, 1, "6.0000", 101);
    const uid = randomUUID().slice(0, 6).toUpperCase();
    await db.serialNumber.createMany({
      data: [
        { skuId: charger.id, serialNo: `PX-${uid}-A`, batchId: lotA.id, status: "IN_STOCK" as const, warehouseId: dil.id, binId: a.id },
        { skuId: charger.id, serialNo: `PX-${uid}-B`, batchId: lotB.id, status: "IN_STOCK" as const, warehouseId: dil.id, binId: b.id },
      ],
    });
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "ELE-CHG-C20", qty: 2 }]));
    const { tasks } = await waveFor([orderId]);
    const first = tasks.find((t) => t.binId === a.id)!;
    await pick(operator1, first, 1, [`PX-${uid}-A`]); // only the first unit is picked; the other waits on its shelf

    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    expect(line.qtyPicked.toNumber()).toBe(1);
    await db.salesOrder.update({ where: { id: orderId }, data: { status: "PACKING" } }); // a packer working on what has been picked so far
    const pkg = await openPackage(operator1, orderId);
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: `PX-${uid}-B` }), "packWrongSerial");
    expect((await scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: `PX-${uid}-A` })).units).toBe(1);
  });

  it("records a case that straddles two lots against both, ships it, and returns it lot by lot", async () => {
    const [a, b] = [shelves[0]!, shelves[11]!];
    const item = sku["PCA-TPA-100"]!;
    const lot1 = await stockUp("PCA-TPA-100", a.id, 3, "2.0000", 150);
    const lot2 = await stockUp("PCA-TPA-100", b.id, 1, "2.0000", 160);
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PCA-TPA-100", qty: 4 }]));
    const { tasks } = await waveFor([orderId]);
    for (const task of tasks) await pick(operator1, task);

    const pkg = await openPackage(operator1, orderId);
    await scanPackItem(operator1, { packageId: pkg.id, code: item.code, qty: 4 });
    const items = await db.packageItem.findMany({ where: { packageId: pkg.id }, orderBy: { qty: "desc" } });
    expect(items.map((i) => [i.batchId, i.qty.toNumber()])).toEqual([[lot1.id, 3], [lot2.id, 1]]);
    await closePackage(operator1, { packageId: pkg.id });
    const shipment = await createShipment(operator1, { orderId, courierId });
    const manifest = await createManifest(operator1, { warehouseId: dil.id, courierId });
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber);
    expect(await handOver([shipment.awbNumber], manifest.id)).toMatchObject({ units: 4 });
    expect([await onHand(stagingId, item.id, lot1.id), await onHand(stagingId, item.id, lot2.id)]).toEqual([0, 0]);

    // Returned under the lots they shipped from, not all under one.
    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    const rma = await createRma(operator1, { salesOrderId: orderId, reason: "CHANGED_MIND", lines: [{ salesOrderLineId: line.id, qty: 4 }] });
    const rmaLines = await db.rmaLine.findMany({ where: { rmaId: rma.id }, orderBy: { qtyRequested: "desc" } });
    expect(rmaLines.map((l) => [l.batchId, l.qtyRequested.toNumber()])).toEqual([[lot1.id, 3], [lot2.id, 1]]);
  });

  it("refuses a pick from a lot that was blocked after the reservation", async () => {
    const lot = await stockUp("PCA-TPA-100", shelves[3]!.id, 5, "1.0000", 110); // expires first, so it is the lot reserved
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PCA-TPA-100", qty: 2 }]));
    const { tasks } = await waveFor([orderId]);
    await db.batch.update({ where: { id: lot.id }, data: { status: "BLOCKED" } });
    await rejects(pick(manager, tasks[0]!), "pickLotBlocked");
    await db.batch.update({ where: { id: lot.id }, data: { status: "AVAILABLE" } });
    expect((await pick(manager, tasks[0]!)).short).toBe(0);
  });

  it("rejects ambiguous orders and oversized waves", async () => {
    const lines = [{ skuId: sku["PCA-SHA-200"]!.id, qty: 1, unitPrice: 100 }, { skuId: sku["PCA-SHA-200"]!.id, qty: 100, unitPrice: 1 }];
    await rejects(createSalesOrder(manager, { ...orderInput([]), lines, allocate: false }), "orderPriceMismatch"); // 101 units at which price?
    await rejects(createSalesOrder(manager, { ...orderInput([{ code: "PCA-SHA-200", qty: 1 }]), shippingFee: -1, allocate: false }), "invalidPrice");
    await rejects(createSalesOrder(manager, { ...orderInput([{ code: "PCA-SHA-200", qty: 1 }]), shippingFee: Number.NaN, allocate: false }), "invalidPrice");
    await rejects(createWave(manager, { warehouseId: dil.id, strategy: "BATCH", orderIds: Array.from({ length: 11 }, () => randomUUID()) }), "waveTooManyOrders");
  });
});

// ── serial-numbered goods and returns ────────────────────────────────────────

describe("serial-numbered goods and returns (RMA)", () => {
  it("reserves, picks, packs and ships individual serial numbers, then takes one back through a return", async () => {
    const charger = sku["ELE-CHG-C20"]!;
    // Three individually numbered chargers on one shelf.
    const shelf = shelves[10]!;
    const lot = await stockUp("ELE-CHG-C20", shelf.id, 3, "6.0000");
    const uid = randomUUID().slice(0, 6).toUpperCase();
    await db.serialNumber.createMany({
      data: [1, 2, 3].map((n) => ({ skuId: charger.id, serialNo: `CH-${uid}-${n}`, batchId: lot.id, status: "IN_STOCK" as const, warehouseId: dil.id, binId: shelf.id })),
    });
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "ELE-CHG-C20", qty: 2 }]));
    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    const reserved = await db.serialNumber.findMany({ where: { salesOrderLineId: line.id, status: "ALLOCATED" }, orderBy: { serialNo: "asc" } });
    expect(reserved).toHaveLength(2);

    const { tasks } = await waveFor([orderId]);
    const serialNos = reserved.map((r) => r.serialNo);
    const byBin = new Map<string, string[]>();
    for (const unit of reserved) byBin.set(unit.binId ?? "", [...(byBin.get(unit.binId ?? "") ?? []), unit.serialNo]);
    for (const task of tasks) {
      const units = byBin.get(task.binId) ?? [];
      await rejects(pick(operator1, task, task.qtyToPick.toNumber(), units.map((_, i) => `NOT-A-SERIAL-${i}`)), "pickWrongSerial");
      await rejects(pick(operator1, task, task.qtyToPick.toNumber(), []), "pickSerialCount");
      await pick(operator1, task, task.qtyToPick.toNumber(), units);
    }
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PICKED");

    const pkg = await openPackage(operator1, orderId);
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: charger.code }), "packSerialRequired");
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: "NOT-A-SERIAL" }), "packWrongSerial");
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: charger.code, qty: 2, serialNo: serialNos[0] }), "packSerialOneByOne");
    await scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: serialNos[0] });
    await rejects(scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: serialNos[0] }), "packSerialAlreadyPacked");
    await scanPackItem(operator1, { packageId: pkg.id, code: charger.code, serialNo: serialNos[1] });
    expect(await closePackage(operator1, { packageId: pkg.id })).toEqual({ orderPacked: true });
    const shipment = await createShipment(operator1, { orderId, courierId });
    const manifest = await createManifest(operator1, { warehouseId: dil.id, courierId });
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber);
    await handOver([shipment.awbNumber], manifest.id);
    expect((await db.serialNumber.findMany({ where: { serialNo: { in: serialNos }, skuId: charger.id } })).every((u) => u.status === "SHIPPED" && u.shipmentId === shipment.id)).toBe(true);

    // Return one of the two units.
    await rejects(createRma(operator1, { salesOrderId: orderId, reason: "DEFECTIVE", lines: [{ salesOrderLineId: line.id, qty: 1, serialNos: ["NOT-A-SERIAL"] }] }), "rmaWrongSerial");
    await rejects(createRma(auditor, { salesOrderId: orderId, reason: "DEFECTIVE", lines: [{ salesOrderLineId: line.id, qty: 1, serialNos: [serialNos[0]!] }] }), "forbidden");
    await rejects(createRma(operator1, { salesOrderId: orderId, reason: "DEFECTIVE", lines: [{ salesOrderLineId: line.id, qty: 3, serialNos: serialNos }] }), "rmaOverReturn");
    const rma = await createRma(operator1, { salesOrderId: orderId, reason: "DEFECTIVE", lines: [{ salesOrderLineId: line.id, qty: 1, serialNos: [serialNos[0]!] }] });
    await rejects(createRma(operator1, { salesOrderId: orderId, reason: "DEFECTIVE", lines: [{ salesOrderLineId: line.id, qty: 1, serialNos: [serialNos[0]!] }] }), "rmaSerialAlreadyReturned");
    const rmaLine = await db.rmaLine.findFirstOrThrow({ where: { rmaId: rma.id } });

    await rejects(receiveRma(operator1, rma.id, [{ lineId: rmaLine.id, qty: 1, serialNo: serialNos[0] }]), "invalidState"); // not authorised yet
    await rejects(authorizeRma(operator1, rma.id), "forbidden"); // deciding is the manager's
    await authorizeRma(manager, rma.id);
    await rejects(receiveRma(operator1, rma.id, [{ lineId: rmaLine.id, qty: 1, serialNo: serialNos[1] }]), "rmaWrongSerial"); // the other unit
    const stockBefore = await onHand(returnsBinId, charger.id, undefined, "PENDING_QC");
    await receiveRma(operator1, rma.id, [{ lineId: rmaLine.id, qty: 1, serialNo: serialNos[0] }]);
    expect(await onHand(returnsBinId, charger.id, undefined, "PENDING_QC")).toBe(stockBefore + 1);
    expect(await db.serialNumber.findFirstOrThrow({ where: { serialNo: serialNos[0], skuId: charger.id } })).toMatchObject({ status: "RETURNED", binId: returnsBinId });
    expect((await db.rma.findUniqueOrThrow({ where: { id: rma.id } })).status).toBe("RECEIVED");
    const reversal = await db.journalEntry.findFirstOrThrow({ where: { type: "COGS", referenceType: "RMA", referenceId: rma.id }, include: { lines: true } });
    expect(reversal.lines.find((l) => l.accountCode === "1300")?.debit.toNumber()).toBeGreaterThan(0); // inventory is debited back

    await rejects(decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 1, toSupplier: 0, writeOff: 0 }]), "invalidState"); // not inspected
    await rejects(inspectRma(operator1, rma.id, [{ lineId: rmaLine.id, disposition: "RESTOCK" }]), "forbidden"); // operators do not inspect
    await inspectRma(manager, rma.id, [{ lineId: rmaLine.id, disposition: "RESTOCK", notes: "Works fine, box damaged" }]);
    expect((await db.rma.findUniqueOrThrow({ where: { id: rma.id } })).status).toBe("INSPECTED");

    const bin = shelves[6]!;
    await rejects(decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 1, toSupplier: 0, writeOff: 0 }]), "binNotFound"); // a destination is needed
    await rejects(decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 0, toSupplier: 0, writeOff: 0 }]), "rmaDecisionSum");
    await decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 1, toSupplier: 0, writeOff: 0, restockBinCode: bin.code }]);
    expect(await db.serialNumber.findFirstOrThrow({ where: { serialNo: serialNos[0], skuId: charger.id } })).toMatchObject({ status: "IN_STOCK", binId: bin.id });
    expect(await onHand(returnsBinId, charger.id, undefined, "PENDING_QC")).toBe(stockBefore);
    expect((await db.rma.findUniqueOrThrow({ where: { id: rma.id } })).status).toBe("COMPLETED");
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("SHIPPED"); // one of two came back

    // The restocked charger is a normal unit again: it can be sold, packed and shipped a second time, and returned again.
    const resale = await createSalesOrder(manager, orderInput([{ code: "ELE-CHG-C20", qty: 2 }]));
    const resaleLine = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: resale.id } });
    const reserved2 = await db.serialNumber.findMany({ where: { salesOrderLineId: resaleLine.id, status: "ALLOCATED" } });
    expect(reserved2.map((u) => u.serialNo)).toContain(serialNos[0]);
    const wave2 = await waveFor([resale.id]);
    for (const task of wave2.tasks) {
      const units = reserved2.filter((u) => u.binId === task.binId).map((u) => u.serialNo);
      await pick(operator1, task, task.qtyToPick.toNumber(), units);
    }
    const shipment2 = await packAndLabel(resale.id); // the unit's old carton on file must not block the new one
    const manifest2 = await createManifest(operator1, { warehouseId: dil.id, courierId });
    await addShipmentToManifest(operator1, manifest2.id, shipment2.awbNumber);
    await handOver([shipment2.awbNumber], manifest2.id);
    const again = await createRma(operator1, { salesOrderId: resale.id, reason: "DEFECTIVE", lines: [{ salesOrderLineId: resaleLine.id, qty: 1, serialNos: [serialNos[0]!] }] });
    expect(again.rmaNumber).toMatch(/^RMA-/);
  });

  it("splits a returned line three ways: back on the shelf, back to the supplier, written off — each with its own stock and journal", async () => {
    const shelf = shelves[7]!;
    await stockUp("PCA-SHA-200", shelf.id, 20, "3.0000");
    const { id: orderId } = await createSalesOrder(manager, orderInput([{ code: "PCA-SHA-200", qty: 6 }]));
    const { tasks } = await waveFor([orderId]);
    for (const task of tasks) await pick(operator1, task);
    const shipment = await packAndLabel(orderId);
    const manifest = await createManifest(operator1, { warehouseId: dil.id, courierId });
    await addShipmentToManifest(operator1, manifest.id, shipment.awbNumber);
    await handOver([shipment.awbNumber], manifest.id);
    const line = await db.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: orderId } });
    const valuationAfterShip = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: sku["PCA-SHA-200"]!.id } } });

    const rma = await createRma(operator1, { salesOrderId: orderId, reason: "DAMAGED_IN_TRANSIT", externalRef: "RET-1", lines: [{ salesOrderLineId: line.id, qty: 6 }] });
    await rejects(rejectRma(manager, rma.id, ""), "rmaReasonRequired");
    await authorizeRma(manager, rma.id);
    const rmaLine = await db.rmaLine.findFirstOrThrow({ where: { rmaId: rma.id } });
    await rejects(receiveRma(operator1, rma.id, [{ lineId: rmaLine.id, qty: 7 }]), "rmaOverReceipt");
    await receiveRma(operator1, rma.id, [{ lineId: rmaLine.id, qty: 6 }]);

    // Returned goods re-enter the books at the cost they left with (read back from the shipment's ledger row).
    const shipUnit = (await db.stockLedger.findFirstOrThrow({ where: { movementType: "SHIP", referenceId: shipment.id } })).unitCost!.toNumber();
    const valuationAfterReceipt = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: sku["PCA-SHA-200"]!.id } } });
    expect(valuationAfterReceipt.totalValue.sub(valuationAfterShip.totalValue).toNumber()).toBeCloseTo(6 * shipUnit, 2);

    const shelfLotBefore = await onHand(shelf.id, sku["PCA-SHA-200"]!.id, tasks[0]!.batchId);
    const supplier = await db.supplier.findFirstOrThrow({ where: { isActive: true } });
    await inspectRma(manager, rma.id, [{ lineId: rmaLine.id, disposition: "RETURN_TO_SUPPLIER", supplierId: supplier.id }]);
    await rejects(decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 3, toSupplier: 2, writeOff: 2 }]), "rmaDecisionSum"); // 7 ≠ 6
    await decideRma(manager, rma.id, [{ lineId: rmaLine.id, restock: 3, toSupplier: 2, writeOff: 1, restockBinCode: shelf.code }], "Split after inspection");

    const done = await db.rmaLine.findUniqueOrThrow({ where: { id: rmaLine.id } });
    expect([done.qtyRestocked, done.qtyReturnedToSupplier, done.qtyWrittenOff].map((q) => q.toNumber())).toEqual([3, 2, 1]);
    expect(await onHand(returnsBinId, sku["PCA-SHA-200"]!.id, undefined, "PENDING_QC")).toBe(0);
    // The restocked units go back under the lot they were picked from (not necessarily the one stocked above).
    expect(await onHand(shelf.id, sku["PCA-SHA-200"]!.id, tasks[0]!.batchId)).toBe(shelfLotBefore + 3);
    const types = await db.stockLedger.groupBy({ by: ["movementType"], where: { referenceType: "RMA", referenceId: rma.id }, _sum: { qtyChange: true } });
    expect(Object.fromEntries(types.map((t) => [t.movementType, t._sum.qtyChange?.toNumber()]))).toEqual({ RMA_RECEIPT: 6, BIN_MOVE: 0, RETURN_TO_SUPPLIER: -2, WRITE_OFF: -1 });
    const journals = await db.journalEntry.findMany({ where: { referenceType: "RMA", referenceId: rma.id }, include: { lines: true } });
    expect(journals.map((j) => j.type).sort()).toEqual(["COGS", "GRNI", "INVENTORY_ADJUSTMENT"]);
    for (const journal of journals) {
      expect(journal.lines.reduce((s, l) => s + l.debit.toNumber(), 0)).toBeCloseTo(journal.lines.reduce((s, l) => s + l.credit.toNumber(), 0), 2);
    }
    expect(journals.find((j) => j.type === "GRNI")!.totalAmount.toNumber()).toBeCloseTo(2 * shipUnit, 1); // 2 units back to the supplier
    expect(journals.find((j) => j.type === "INVENTORY_ADJUSTMENT")!.totalAmount.toNumber()).toBeCloseTo(shipUnit, 1); // 1 unit written off
    expect((await db.rma.findUniqueOrThrow({ where: { id: rma.id } })).status).toBe("COMPLETED");
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("RETURNED"); // every shipped unit came back
  });
});
