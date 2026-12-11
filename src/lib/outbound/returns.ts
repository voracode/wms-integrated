import { randomUUID } from "node:crypto";

import { Prisma, type RmaDisposition, type RmaReason } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts, orderJournalRef } from "../accounting";
import { todayInDili } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { resolveBin } from "../inbound/lookup";
import { assertBinAccepts } from "../inbound/putaway";
import { bookAdjustmentJournal } from "../inventory/adjustments";
import { postMovement } from "../inventory/posting";
import { lockValuation, valuationIssueValue, valuationReceive, valuationReferenceCost } from "../inventory/valuation";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { findReturnsBin } from "./common";
import { lockOrder } from "./orders";

/**
 * Reverse logistics (RMA).
 *
 *   RMA_PENDING → AUTHORIZED → RECEIVED → INSPECTED → COMPLETED          (REJECTED, CANCELLED)
 *
 *   intake ..... goods scanned in: they sit in the RETURNS bin as PENDING_QC and re-enter the books at the cost
 *                they left with (COGS reversal journal)
 *   inspect .... the inspector records condition and a recommended disposition per line
 *   decide ..... the manager splits each line into RESTOCK (back to a shelf, sellable again), RETURN_TO_SUPPLIER and
 *                WRITE_OFF; every part posts its own stock movement and journal
 */

const ACTIVE_RMA = ["RMA_PENDING", "AUTHORIZED", "IN_TRANSIT", "RECEIVED", "INSPECTED", "COMPLETED"] as const;
const text = (value: string | null | undefined, max: number): string | null => {
  const v = value?.trim();
  if (!v) return null;
  if (v.length > max) throw new DomainError("tooLong");
  return v;
};

async function lockRma(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM rmas WHERE id = ${id}::uuid FOR UPDATE`;
  const rma = await tx.rma.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" }, include: { sku: true } }, warehouse: { select: { code: true } } } });
  if (!rma) throw new DomainError("notFound");
  return rma;
}

// ── request ──────────────────────────────────────────────────────────────────

export interface CreateRmaInput {
  salesOrderId: string;
  reason: RmaReason;
  externalRef?: string | null;
  customerName?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  lines: { salesOrderLineId: string; qty: number; serialNos?: string[] }[];
}

/** Open a return against a shipped order. What can come back is what was shipped minus what is already being returned. */
export async function createRma(actor: Actor, input: CreateRmaInput): Promise<{ id: string; rmaNumber: string }> {
  requireCan(actor, "rma.intake");
  if (input.lines.length === 0) throw new DomainError("rmaNeedsLines");

  return getDb().$transaction(async (tx) => {
    const order = await lockOrder(tx, input.salesOrderId);
    requireWarehouse(actor, order.warehouseId);
    if (order.status !== "SHIPPED" && order.status !== "DELIVERED" && order.status !== "RETURNED") throw new DomainError("rmaOrderNotShipped");
    const warehouse = await tx.warehouse.findUniqueOrThrow({ where: { id: order.warehouseId }, select: { code: true } });

    const lines: Prisma.RmaLineCreateWithoutRmaInput[] = [];
    const seen = new Set<string>();
    for (const wanted of input.lines) {
      if (seen.has(wanted.salesOrderLineId)) throw new DomainError("rmaDuplicateLine");
      seen.add(wanted.salesOrderLineId);
      if (!isValidQuantity(wanted.qty)) throw new DomainError("invalidQuantity");
      const line = order.lines.find((l) => l.id === wanted.salesOrderLineId);
      if (!line) throw new DomainError("notFound");

      const committed = await tx.rmaLine.aggregate({
        where: { salesOrderLineId: line.id, rma: { status: { in: [...ACTIVE_RMA] } } },
        _sum: { qtyRequested: true },
      });
      const returnable = line.qtyShipped.sub(committed._sum.qtyRequested ?? 0);
      if (returnable.lt(wanted.qty)) throw new DomainError("rmaOverReturn", { sku: line.sku.code, max: Math.max(0, returnable.toNumber()) });

      const shippedFrom = await tx.stockAllocation.findFirst({ where: { salesOrderLineId: line.id, status: "PICKED" }, orderBy: { qty: "desc" }, select: { batchId: true } });
      if (line.sku.trackingType === "SERIAL") {
        const serialNos = [...new Set((wanted.serialNos ?? []).map((s) => s.trim()).filter(Boolean))];
        if (!Number.isInteger(wanted.qty) || serialNos.length !== wanted.qty) throw new DomainError("rmaSerialCount", { count: wanted.qty });
        const units = await tx.serialNumber.findMany({ where: { skuId: line.skuId, serialNo: { in: serialNos }, salesOrderLineId: line.id, status: "SHIPPED" } });
        if (units.length !== serialNos.length) throw new DomainError("rmaWrongSerial");
        // Only returns of THIS sale count: a unit that was returned, restocked and sold again may be returned again.
        const taken = await tx.rmaLine.findMany({ where: { serialNumberId: { in: units.map((u) => u.id) }, salesOrderLineId: line.id, rma: { status: { in: [...ACTIVE_RMA] } } }, select: { id: true } });
        if (taken.length > 0) throw new DomainError("rmaSerialAlreadyReturned");
        for (const unit of units) {
          lines.push({
            lineNo: lines.length + 1, qtyRequested: 1, sku: { connect: { id: line.skuId } }, salesOrderLine: { connect: { id: line.id } },
            serialNumber: { connect: { id: unit.id } }, ...(unit.batchId ? { batch: { connect: { id: unit.batchId } } } : {}),
          });
        }
      } else {
        // Units go back under the lot(s) they shipped from: split the quantity over the lots, largest shipped first,
        // net of what other active returns already cover for each lot.
        const shippedByLot = await tx.packageItem.groupBy({
          by: ["batchId"], where: { salesOrderLineId: line.id, package: { status: "SHIPPED" } }, _sum: { qty: true },
        });
        const committedByLot = await tx.rmaLine.groupBy({
          by: ["batchId"], where: { salesOrderLineId: line.id, rma: { status: { in: [...ACTIVE_RMA] } } }, _sum: { qtyRequested: true },
        });
        const committedMap = new Map(committedByLot.map((c) => [c.batchId ?? "", c._sum.qtyRequested ?? new Prisma.Decimal(0)]));
        let left = new Prisma.Decimal(wanted.qty);
        const parts: { batchId: string | null; qty: Prisma.Decimal }[] = [];
        for (const lot of [...shippedByLot].sort((a, b) => (b._sum.qty ?? new Prisma.Decimal(0)).cmp(a._sum.qty ?? new Prisma.Decimal(0)))) {
          if (left.lte(0) || !lot.batchId) continue;
          const room = (lot._sum.qty ?? new Prisma.Decimal(0)).sub(committedMap.get(lot.batchId) ?? 0);
          if (room.lte(0)) continue;
          const take = Prisma.Decimal.min(room, left);
          parts.push({ batchId: lot.batchId, qty: take });
          left = left.sub(take);
        }
        if (left.gt(0)) parts.push({ batchId: shippedFrom?.batchId ?? null, qty: left });
        for (const part of parts) {
          lines.push({
            lineNo: lines.length + 1, qtyRequested: part.qty, sku: { connect: { id: line.skuId } }, salesOrderLine: { connect: { id: line.id } },
            ...(part.batchId ? { batch: { connect: { id: part.batchId } } } : {}),
          });
        }
      }
    }

    const now = new Date();
    const rma = await tx.rma.create({
      data: {
        rmaNumber: await nextNumber(tx, "RMA", warehouse.code, now), warehouseId: order.warehouseId, salesOrderId: order.id, status: "RMA_PENDING", reason: input.reason,
        customerName: text(input.customerName, 160) ?? order.customerName, customerEmail: text(input.customerEmail, 160) ?? order.customerEmail, customerPhone: text(input.customerPhone, 40) ?? order.customerPhone,
        externalRef: text(input.externalRef, 80), requestedAt: now, createdById: actor.id, lines: { create: lines },
      },
      select: { id: true, rmaNumber: true },
    });
    await auditAs(tx, actor, { action: "rma.create", entityType: "Rma", entityId: rma.id, warehouseId: order.warehouseId, after: { rma: rma.rmaNumber, order: order.orderNumber, reason: input.reason, lines: lines.length } });
    return rma;
  });
}

async function simpleTransition(
  actor: Actor,
  permission: "rma.decide" | "rma.intake",
  rmaId: string,
  from: string[],
  to: "AUTHORIZED" | "REJECTED" | "CANCELLED",
  extra: { notes?: string; requireNothingReceived?: boolean } = {},
): Promise<void> {
  requireCan(actor, permission);
  await getDb().$transaction(async (tx) => {
    const rma = await lockRma(tx, rmaId);
    requireWarehouse(actor, rma.warehouseId);
    if (!from.includes(rma.status)) throw new DomainError("invalidState");
    if (extra.requireNothingReceived && rma.lines.some((l) => l.qtyReceived.gt(0))) throw new DomainError("rmaAlreadyReceived");
    await tx.rma.update({
      where: { id: rmaId },
      data: { status: to, ...(to === "AUTHORIZED" ? { authorizedAt: new Date(), authorizedById: actor.id } : {}), ...(extra.notes ? { resolutionNotes: extra.notes } : {}), ...(to === "REJECTED" || to === "CANCELLED" ? { completedAt: new Date() } : {}) },
    });
    await enqueueEvent(tx, {
      aggregateType: "Rma", aggregateId: rmaId, eventType: `rma.${to.toLowerCase()}`, dedupeKey: `rma.${to.toLowerCase()}:${rmaId}`,
      warehouseId: rma.warehouseId, correlationId: rma.rmaNumber, payload: { rma: rma.rmaNumber, externalRef: rma.externalRef, status: to, notes: extra.notes ?? null },
    });
    await auditAs(tx, actor, { action: `rma.${to.toLowerCase()}`, entityType: "Rma", entityId: rmaId, warehouseId: rma.warehouseId, before: { status: rma.status }, after: { status: to, notes: extra.notes ?? null } });
  });
}

export const authorizeRma = (actor: Actor, id: string) => simpleTransition(actor, "rma.decide", id, ["RMA_PENDING"], "AUTHORIZED");
export async function rejectRma(actor: Actor, id: string, reason: string): Promise<void> {
  const why = reason.trim();
  if (!why || why.length > 500) throw new DomainError("rmaReasonRequired");
  await simpleTransition(actor, "rma.decide", id, ["RMA_PENDING", "AUTHORIZED"], "REJECTED", { notes: why, requireNothingReceived: true });
}
export const cancelRma = (actor: Actor, id: string) => simpleTransition(actor, "rma.intake", id, ["RMA_PENDING", "AUTHORIZED"], "CANCELLED", { requireNothingReceived: true });

// ── intake ───────────────────────────────────────────────────────────────────

export interface RmaReceiptInput {
  lineId: string;
  qty: number;
  /** Serial-numbered goods: the unit's serial number (it must be the one the return was opened for). */
  serialNo?: string;
}

async function batchOf(tx: Tx, line: { batchId: string | null; skuId: string }): Promise<string> {
  if (line.batchId) return line.batchId;
  const batch = await tx.batch.findFirst({ where: { skuId: line.skuId, isDefault: true }, select: { id: true } });
  if (!batch) throw new DomainError("invalidState");
  return batch.id;
}

/** What the units cost when they left: the SHIP ledger rows of this order for that SKU and lot. */
async function originalUnitCost(
  tx: Tx,
  input: { orderId: string | null; skuId: string; batchId: string; warehouseId: string; standardCost: Prisma.Decimal; serialNumberId?: string },
): Promise<Prisma.Decimal> {
  // A return whose order link is gone has no shipment to read the cost from: it re-enters at the current reference cost.
  const shipments = input.orderId ? await tx.shipment.findMany({ where: { salesOrderId: input.orderId }, select: { id: true } }) : [];
  const rows = shipments.length === 0 ? [] : await tx.stockLedger.findMany({
    where: {
      movementType: "SHIP", referenceType: "SHIPMENT", referenceId: { in: shipments.map((s) => s.id) }, skuId: input.skuId, batchId: input.batchId,
      ...(input.serialNumberId ? { serialNumberId: input.serialNumberId } : {}),
    },
    select: { qtyChange: true, valueChange: true, unitCost: true },
  });
  if (rows.length > 0) {
    // Quantity-weighted over every take of that lot (FIFO layers may have had different costs): each unit goes back at
    // the average of what actually left.
    const qty = rows.reduce((s, r) => s.add(r.qtyChange.abs()), new Prisma.Decimal(0));
    const value = rows.reduce((s, r) => s.add((r.valueChange ?? r.qtyChange.mul(r.unitCost ?? 0)).abs()), new Prisma.Decimal(0));
    if (qty.gt(0)) return value.div(qty).toDecimalPlaces(4);
  }
  return valuationReferenceCost(tx, { warehouseId: input.warehouseId, skuId: input.skuId, standardCost: input.standardCost });
}

/** Book returned goods into the RETURNS bin, awaiting inspection. */
export async function receiveRma(actor: Actor, rmaId: string, receipts: RmaReceiptInput[]): Promise<{ status: string; units: number }> {
  requireCan(actor, "rma.intake");
  const wanted = receipts.filter((r) => r.qty !== 0);
  if (wanted.length === 0) throw new DomainError("nothingToReceive");
  if (wanted.some((r) => !isValidQuantity(r.qty))) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const rma = await lockRma(tx, rmaId);
    requireWarehouse(actor, rma.warehouseId);
    if (rma.status !== "AUTHORIZED") throw new DomainError("invalidState");
    const returnsBin = await findReturnsBin(tx, rma.warehouseId);

    const taking = new Map<string, Prisma.Decimal>();
    const resolved = wanted.map((receipt) => {
      const line = rma.lines.find((l) => l.id === receipt.lineId);
      if (!line) throw new DomainError("notFound");
      const qty = new Prisma.Decimal(receipt.qty);
      const total = (taking.get(line.id) ?? new Prisma.Decimal(0)).add(qty);
      taking.set(line.id, total);
      if (line.qtyReceived.add(total).gt(line.qtyRequested)) throw new DomainError("rmaOverReceipt", { sku: line.sku.code, max: line.qtyRequested.sub(line.qtyReceived).toNumber() });
      return { line, qty, serialNo: receipt.serialNo?.trim() };
    });
    resolved.sort((a, b) => a.line.skuId.localeCompare(b.line.skuId) || a.line.lineNo - b.line.lineNo);
    for (const skuId of [...new Set(resolved.map((r) => r.line.skuId))]) await lockValuation(tx, rma.warehouseId, skuId);

    const now = new Date();
    let value = new Prisma.Decimal(0);
    let units = new Prisma.Decimal(0);
    for (const { line, qty, serialNo } of resolved) {
      const batchId = await batchOf(tx, line);
      let serialNumberId: string | undefined;
      if (line.sku.trackingType === "SERIAL") {
        if (!line.serialNumberId || !qty.equals(1)) throw new DomainError("rmaWrongSerial");
        const unit = await tx.serialNumber.findUniqueOrThrow({ where: { id: line.serialNumberId } });
        if (!serialNo || serialNo !== unit.serialNo || unit.status !== "SHIPPED") throw new DomainError("rmaWrongSerial");
        serialNumberId = unit.id;
      }
      const unitCost = await originalUnitCost(tx, { orderId: rma.salesOrderId, skuId: line.skuId, batchId, warehouseId: rma.warehouseId, standardCost: line.sku.standardCost, serialNumberId });
      await valuationReceive(tx, { warehouseId: rma.warehouseId, skuId: line.skuId, method: line.sku.costingMethod, batchId, qty, unitCost, receivedAt: now });
      await postMovement(tx, {
        warehouseId: rma.warehouseId, binId: returnsBin.id, skuId: line.skuId, batchId, status: "PENDING_QC", qty, type: "RMA_RECEIPT",
        referenceType: "RMA", referenceId: rma.id, referenceNo: rma.rmaNumber, performedById: actor.id, unitCost, occurredAt: now, correlationId: randomUUID(), serialNumberId,
      });
      if (serialNumberId) await tx.serialNumber.update({ where: { id: serialNumberId }, data: { status: "RETURNED", warehouseId: rma.warehouseId, binId: returnsBin.id } });
      await tx.rmaLine.update({ where: { id: line.id }, data: { qtyReceived: { increment: qty }, batchId } });
      value = value.add(qty.mul(unitCost).toDecimalPlaces(2));
      units = units.add(qty);
    }

    // The sale is partly undone: cost of goods sold goes back into inventory. Goods coming back from the unit's own
    // shop were never sold: they come back out of inventory in transit, as the shop's books send them.
    if (value.gt(0)) {
      const gl = await getGlAccounts(tx);
      const fromShop = rma.salesOrderId
        ? (await tx.salesOrder.findUniqueOrThrow({ where: { id: rma.salesOrderId }, select: { fulfilment: true } })).fulfilment === "STORE_REPLENISHMENT"
        : false;
      await createJournalEntry(tx, {
        type: fromShop ? "STORE_REPLENISHMENT" : "COGS", warehouseId: rma.warehouseId, warehouseCode: rma.warehouse.code, referenceType: "RMA", referenceId: rma.id, referenceNo: rma.rmaNumber,
        description: fromShop ? `Stock back from shop ${rma.rmaNumber}` : `COGS reversal for ${rma.rmaNumber}`, at: now, ...(rma.salesOrderId ? { order: await orderJournalRef(tx, rma.salesOrderId) } : {}),
        lines: [
          { account: gl.inventory, debit: value, description: `Return ${rma.rmaNumber}` },
          { account: fromShop ? gl.inventoryInTransit : gl.cogs, credit: value, description: `Return ${rma.rmaNumber}` },
        ],
      });
    }

    const fresh = await tx.rmaLine.findMany({ where: { rmaId } });
    const complete = fresh.every((l) => l.qtyReceived.gte(l.qtyRequested));
    const status = complete ? "RECEIVED" : rma.status;
    if (complete) await tx.rma.update({ where: { id: rmaId }, data: { status: "RECEIVED", receivedAt: now } });
    await enqueueEvent(tx, {
      aggregateType: "Rma", aggregateId: rmaId, eventType: "rma.received", dedupeKey: `rma.received:${rmaId}:${fresh.reduce((s, l) => s.add(l.qtyReceived), new Prisma.Decimal(0)).toString()}`,
      warehouseId: rma.warehouseId, correlationId: rma.rmaNumber, payload: { rma: rma.rmaNumber, units: units.toString(), complete },
    });
    await auditAs(tx, actor, { action: "rma.receive", entityType: "Rma", entityId: rmaId, warehouseId: rma.warehouseId, after: { units: units.toString(), status, value: value.toFixed(2) } });
    return { status, units: units.toNumber() };
  });
}

/** Accept what has arrived and forget the rest of an RMA that will not be completed (lines with nothing received are dropped). */
export async function closeRmaReceiving(actor: Actor, rmaId: string): Promise<void> {
  requireCan(actor, "rma.decide");
  await getDb().$transaction(async (tx) => {
    const rma = await lockRma(tx, rmaId);
    requireWarehouse(actor, rma.warehouseId);
    if (rma.status !== "AUTHORIZED") throw new DomainError("invalidState");
    if (!rma.lines.some((l) => l.qtyReceived.gt(0))) throw new DomainError("rmaNothingReceived");
    await tx.rmaLine.deleteMany({ where: { rmaId, qtyReceived: { equals: 0 } } });
    for (const line of rma.lines.filter((l) => l.qtyReceived.gt(0) && l.qtyReceived.lt(l.qtyRequested))) {
      await tx.rmaLine.update({ where: { id: line.id }, data: { qtyRequested: line.qtyReceived } });
    }
    await tx.rma.update({ where: { id: rmaId }, data: { status: "RECEIVED", receivedAt: new Date() } });
    await auditAs(tx, actor, { action: "rma.close_receiving", entityType: "Rma", entityId: rmaId, warehouseId: rma.warehouseId, before: { status: "AUTHORIZED" }, after: { status: "RECEIVED" } });
  });
}

// ── inspection ───────────────────────────────────────────────────────────────

export interface RmaInspectionInput {
  lineId: string;
  disposition: Exclude<RmaDisposition, "PENDING">;
  notes?: string | null;
  /** Required for RETURN_TO_SUPPLIER. */
  supplierId?: string | null;
}

/** The inspector's findings per line. When every line has one the return is INSPECTED and waits for the manager's decision. */
export async function inspectRma(actor: Actor, rmaId: string, inspections: RmaInspectionInput[]): Promise<void> {
  requireCan(actor, "rma.inspect");
  if (inspections.length === 0) throw new DomainError("rmaNothingInspected");

  await getDb().$transaction(async (tx) => {
    const rma = await lockRma(tx, rmaId);
    requireWarehouse(actor, rma.warehouseId);
    if (rma.status !== "RECEIVED") throw new DomainError("invalidState");

    const now = new Date();
    for (const inspection of inspections) {
      const line = rma.lines.find((l) => l.id === inspection.lineId);
      if (!line) throw new DomainError("notFound");
      if (!["RESTOCK", "RETURN_TO_SUPPLIER", "WRITE_OFF"].includes(inspection.disposition)) throw new DomainError("rmaDispositionInvalid");
      const notes = text(inspection.notes, 500);
      let supplierId: string | null = null;
      if (inspection.disposition === "RETURN_TO_SUPPLIER") {
        // Goods go back to a supplier of the unit that owns them.
        if (!inspection.supplierId || !(await tx.supplier.findFirst({ where: { id: inspection.supplierId, isActive: true, businessUnitId: line.sku.businessUnitId }, select: { id: true } }))) throw new DomainError("rmaSupplierRequired");
        supplierId = inspection.supplierId;
      }
      await tx.rmaLine.update({ where: { id: line.id }, data: { disposition: inspection.disposition, inspectionNotes: notes, inspectedById: actor.id, inspectedAt: now, supplierId } });
    }
    const pending = await tx.rmaLine.count({ where: { rmaId, disposition: "PENDING" } });
    if (pending === 0) await tx.rma.update({ where: { id: rmaId }, data: { status: "INSPECTED" } });
    await auditAs(tx, actor, { action: "rma.inspect", entityType: "Rma", entityId: rmaId, warehouseId: rma.warehouseId, after: { lines: inspections.length, complete: pending === 0 } });
  });
}

// ── decision ─────────────────────────────────────────────────────────────────

export interface RmaDecisionInput {
  lineId: string;
  restock: number;
  toSupplier: number;
  writeOff: number;
  /** Shelf for the restocked units (scan or code). */
  restockBinCode?: string | null;
  /** Supplier for the units going back; defaults to the one the inspector named. */
  supplierId?: string | null;
}

/** The manager's final split of every returned line; each part is posted to stock and to the books. */
export async function decideRma(actor: Actor, rmaId: string, decisions: RmaDecisionInput[], notes?: string | null): Promise<{ restocked: number; returned: number; writtenOff: number }> {
  requireCan(actor, "rma.decide");
  const resolutionNotes = text(notes, 500);
  for (const d of decisions) {
    if (![d.restock, d.toSupplier, d.writeOff].every((q) => isValidQuantity(q, true))) throw new DomainError("invalidQuantity");
  }

  return getDb().$transaction(async (tx) => {
    const rma = await lockRma(tx, rmaId);
    requireWarehouse(actor, rma.warehouseId);
    if (rma.status !== "INSPECTED") throw new DomainError("invalidState");
    const returnsBin = await findReturnsBin(tx, rma.warehouseId);
    const today = todayInDili();

    // Validate everything before the first posting.
    const plan = [] as { line: (typeof rma.lines)[number]; d: RmaDecisionInput; bin: Awaited<ReturnType<typeof resolveBin>>; batchId: string }[];
    for (const line of rma.lines) {
      const d = decisions.find((x) => x.lineId === line.id);
      if (!d) throw new DomainError("rmaDecisionMissing", { sku: line.sku.code });
      const sum = new Prisma.Decimal(d.restock).add(d.toSupplier).add(d.writeOff);
      if (!sum.equals(line.qtyReceived)) throw new DomainError("rmaDecisionSum", { sku: line.sku.code, max: line.qtyReceived.toNumber() });
      if (line.serialNumberId && (d.restock + d.toSupplier + d.writeOff !== 1 || !Number.isInteger(d.restock))) throw new DomainError("rmaWrongSerial");
      if (d.toSupplier > 0) {
        const supplierId = d.supplierId ?? line.supplierId;
        if (!supplierId || !(await tx.supplier.findFirst({ where: { id: supplierId, isActive: true, businessUnitId: line.sku.businessUnitId }, select: { id: true } }))) throw new DomainError("rmaSupplierRequired");
        await tx.rmaLine.update({ where: { id: line.id }, data: { supplierId } });
      }
      const batchId = await batchOf(tx, line);
      let bin: Awaited<ReturnType<typeof resolveBin>> = null;
      if (d.restock > 0) {
        bin = d.restockBinCode ? await resolveBin(tx, rma.warehouseId, d.restockBinCode) : null;
        if (!bin) throw new DomainError("binNotFound");
        const batch = await tx.batch.findUniqueOrThrow({ where: { id: batchId } });
        if (batch.expiryDate && batch.expiryDate < today) throw new DomainError("rmaExpiredLot");
        // A held, blocked or recalled lot must not come back as sellable stock (allocation would never see it again).
        if (batch.status !== "AVAILABLE") throw new DomainError("rmaLotBlocked");
        await tx.$queryRaw`SELECT 1 FROM bins WHERE id = ${bin.id}::uuid FOR UPDATE`;
        await assertBinAccepts(tx, { bin, sku: line.sku, qty: d.restock, stockStatus: "AVAILABLE" });
      }
      plan.push({ line, d, bin, batchId });
    }
    plan.sort((a, b) => a.line.skuId.localeCompare(b.line.skuId) || a.line.lineNo - b.line.lineNo);
    for (const skuId of [...new Set(plan.map((p) => p.line.skuId))]) await lockValuation(tx, rma.warehouseId, skuId);

    const now = new Date();
    let returnedValue = new Prisma.Decimal(0);
    const writeOffValues: Prisma.Decimal[] = [];
    let restocked = 0, returned = 0, writtenOff = 0;

    for (const { line, d, bin, batchId } of plan) {
      const base = { warehouseId: rma.warehouseId, skuId: line.skuId, batchId, referenceType: "RMA" as const, referenceId: rma.id, referenceNo: rma.rmaNumber, performedById: actor.id, occurredAt: now };
      const serialNumberId = line.serialNumberId ?? undefined;

      if (d.restock > 0 && bin) {
        const correlationId = randomUUID();
        await postMovement(tx, { ...base, binId: returnsBin.id, status: "PENDING_QC", qty: -d.restock, type: "BIN_MOVE", correlationId, serialNumberId });
        await postMovement(tx, { ...base, binId: bin.id, status: "AVAILABLE", qty: d.restock, type: "BIN_MOVE", correlationId, serialNumberId });
        if (serialNumberId) await tx.serialNumber.update({ where: { id: serialNumberId }, data: { status: "IN_STOCK", binId: bin.id, warehouseId: rma.warehouseId, salesOrderLineId: null, shipmentId: null, shippedAt: null } });
        restocked += d.restock;
      }
      if (d.toSupplier > 0) {
        const issued = await valuationIssueValue(tx, { warehouseId: rma.warehouseId, skuId: line.skuId, method: line.sku.costingMethod, qty: d.toSupplier });
        await postMovement(tx, { ...base, binId: returnsBin.id, status: "PENDING_QC", qty: -d.toSupplier, type: "RETURN_TO_SUPPLIER", unitCost: issued.unitCost, valueChange: issued.value.neg(), correlationId: randomUUID(), serialNumberId });
        if (serialNumberId) await tx.serialNumber.update({ where: { id: serialNumberId }, data: { status: "SCRAPPED", binId: null, warehouseId: null } });
        returnedValue = returnedValue.add(issued.value);
        returned += d.toSupplier;
      }
      if (d.writeOff > 0) {
        const issued = await valuationIssueValue(tx, { warehouseId: rma.warehouseId, skuId: line.skuId, method: line.sku.costingMethod, qty: d.writeOff });
        await postMovement(tx, { ...base, binId: returnsBin.id, status: "PENDING_QC", qty: -d.writeOff, type: "WRITE_OFF", reason: "DAMAGE", unitCost: issued.unitCost, valueChange: issued.value.neg(), correlationId: randomUUID(), serialNumberId });
        if (serialNumberId) await tx.serialNumber.update({ where: { id: serialNumberId }, data: { status: "SCRAPPED", binId: null, warehouseId: null } });
        writeOffValues.push(issued.value.neg());
        writtenOff += d.writeOff;
      }
      const dominant: RmaDisposition = d.restock >= d.toSupplier && d.restock >= d.writeOff ? "RESTOCK" : d.toSupplier >= d.writeOff ? "RETURN_TO_SUPPLIER" : "WRITE_OFF";
      await tx.rmaLine.update({
        where: { id: line.id },
        data: { qtyRestocked: d.restock, qtyReturnedToSupplier: d.toSupplier, qtyWrittenOff: d.writeOff, disposition: dominant, restockBinId: bin?.id ?? null },
      });
    }

    const gl = await getGlAccounts(tx);
    if (returnedValue.gt(0)) {
      await createJournalEntry(tx, {
        type: "GRNI", warehouseId: rma.warehouseId, warehouseCode: rma.warehouse.code, referenceType: "RMA", referenceId: rma.id, referenceNo: rma.rmaNumber,
        description: `Return to supplier ${rma.rmaNumber}`, at: now,
        lines: [{ account: gl.grni, debit: returnedValue, description: "Supplier credit expected" }, { account: gl.inventory, credit: returnedValue, description: "Stock returned to supplier" }],
      });
    }
    await bookAdjustmentJournal(tx, {
      warehouseId: rma.warehouseId, warehouseCode: rma.warehouse.code, referenceType: "RMA", referenceId: rma.id, referenceNo: rma.rmaNumber,
      description: `Return write-off ${rma.rmaNumber}`, values: writeOffValues, at: now,
    });

    await tx.rma.update({ where: { id: rmaId }, data: { status: "COMPLETED", completedAt: now, resolutionNotes } });
    // A sales order whose every shipped unit has come back is RETURNED.
    if (rma.salesOrderId) {
      const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: rma.salesOrderId }, select: { lines: { select: { id: true, qtyShipped: true } } } });
      const back = await tx.rmaLine.groupBy({ by: ["salesOrderLineId"], where: { rma: { status: "COMPLETED", salesOrderId: rma.salesOrderId } }, _sum: { qtyReceived: true } });
      const received = new Map(back.map((b) => [b.salesOrderLineId, b._sum.qtyReceived ?? new Prisma.Decimal(0)]));
      if (order.lines.every((l) => l.qtyShipped.gt(0) && (received.get(l.id) ?? new Prisma.Decimal(0)).gte(l.qtyShipped))) {
        await tx.salesOrder.update({ where: { id: rma.salesOrderId }, data: { status: "RETURNED" } });
      }
    }
    await enqueueEvent(tx, {
      aggregateType: "Rma", aggregateId: rmaId, eventType: "rma.completed", dedupeKey: `rma.completed:${rmaId}`,
      warehouseId: rma.warehouseId, correlationId: rma.rmaNumber, payload: { rma: rma.rmaNumber, externalRef: rma.externalRef, restocked, returnedToSupplier: returned, writtenOff },
    });
    await auditAs(tx, actor, { action: "rma.decide", entityType: "Rma", entityId: rmaId, warehouseId: rma.warehouseId, before: { status: "INSPECTED" }, after: { status: "COMPLETED", restocked, returned, writtenOff } });
    return { restocked, returned, writtenOff };
  });
}
