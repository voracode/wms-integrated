import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";

import { todayInDili } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { assertBinAccepts } from "../inbound/putaway";
import { resolveBin } from "../inbound/lookup";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { loadAllocatableBalances, planAllocation } from "./allocation";
import { postMovement } from "./posting";
import { lockValuation, valuationIssueValue, valuationReceive } from "./valuation";

/**
 * Inter-warehouse transfers.
 *
 *   DRAFT → REQUESTED → APPROVED → IN_TRANSIT → PARTIALLY_RECEIVED → RECEIVED        (CANCELLED before shipping)
 *
 * Stock leaves the source warehouse when the transfer is SHIPPED (ledger TRANSFER_OUT, valuation issue) and enters the
 * destination when it is RECEIVED (TRANSFER_IN, valuation receipt at the cost that left), so goods on the truck are
 * on nobody's shelf and nobody's balance. Which bins and lots supply a line is decided at shipping time by the same
 * FEFO/FIFO planner the order allocation uses.
 */

const MAX_LINES = 200;

export interface CreateTransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  notes: string | null;
  lines: { skuId: string; qty: number }[];
  /** true = send for approval now; false = keep as a draft. */
  submit: boolean;
}

/** Lock the transfer row and load it; every transition starts here, so concurrent clicks queue up. */
async function lockTransfer(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
  const transfer = await tx.stockTransfer.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { sku: true } },
      fromWarehouse: { select: { id: true, code: true } },
      toWarehouse: { select: { id: true, code: true } },
    },
  });
  if (!transfer) throw new DomainError("notFound");
  return transfer;
}

export async function createTransfer(actor: Actor, input: CreateTransferInput): Promise<{ id: string; transferNumber: string }> {
  requireCan(actor, "inventory.transfer.manage");
  requireWarehouse(actor, input.fromWarehouseId);
  if (input.fromWarehouseId === input.toWarehouseId) throw new DomainError("transferSameWarehouse");
  if (input.lines.length === 0) throw new DomainError("transferNeedsLines");
  if (input.lines.length > MAX_LINES) throw new DomainError("poLineInvalid");
  if (new Set(input.lines.map((l) => l.skuId)).size !== input.lines.length) throw new DomainError("poDuplicateSku");
  if (input.lines.some((l) => !isValidQuantity(l.qty))) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const from = await tx.warehouse.findFirst({ where: { id: input.fromWarehouseId, isActive: true }, select: { id: true, code: true, businessUnitId: true } });
    const to = await tx.warehouse.findFirst({ where: { id: input.toWarehouseId, isActive: true }, select: { id: true, code: true, businessUnitId: true } });
    if (!from || !to) throw new DomainError("warehouseRequired");
    // Stock moves between warehouses of one unit here. Moving goods to another unit is a sale between two companies
    // (inter-unit transfer, a later phase), not a transfer.
    if (from.businessUnitId !== to.businessUnitId) throw new DomainError("businessUnitMismatch");

    const skus = await tx.sku.findMany({
      where: { id: { in: input.lines.map((l) => l.skuId) }, status: "ACTIVE" },
      include: { batches: { where: { isDefault: true }, select: { id: true } } },
    });
    if (skus.length !== input.lines.length) throw new DomainError("poInactiveSku");
    if (skus.some((s) => s.businessUnitId !== from.businessUnitId)) throw new DomainError("businessUnitMismatch");
    // Serial numbers would have to be picked and moved one by one; that screen does not exist yet.
    const serial = skus.find((s) => s.trackingType === "SERIAL");
    if (serial) throw new DomainError("transferSerialUnsupported", { sku: serial.code });

    const now = new Date();
    const transfer = await tx.stockTransfer.create({
      data: {
        transferNumber: await nextNumber(tx, "TR", from.code, now),
        fromWarehouseId: from.id,
        toWarehouseId: to.id,
        status: input.submit ? "REQUESTED" : "DRAFT",
        requestedAt: input.submit ? now : null,
        notes: input.notes,
        createdById: actor.id,
        lines: {
          create: input.lines.map((line, i) => {
            const sku = skus.find((s) => s.id === line.skuId)!;
            const placeholder = sku.batches[0];
            if (!placeholder) throw new DomainError("invalidState");
            // The real lot and bin are chosen when the goods are shipped; the SKU's default lot is a placeholder.
            return { lineNo: i + 1, skuId: line.skuId, batchId: placeholder.id, qtyRequested: new Prisma.Decimal(line.qty) };
          }),
        },
      },
      select: { id: true, transferNumber: true },
    });
    await auditAs(tx, actor, {
      action: "transfer.create",
      entityType: "StockTransfer",
      entityId: transfer.id,
      warehouseId: from.id,
      after: { transferNumber: transfer.transferNumber, to: to.code, lines: input.lines.length, status: input.submit ? "REQUESTED" : "DRAFT" },
    });
    return transfer;
  });
}

export async function requestTransfer(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inventory.transfer.manage");
  await getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.fromWarehouseId);
    if (transfer.status !== "DRAFT") throw new DomainError("invalidState");
    await tx.stockTransfer.update({ where: { id }, data: { status: "REQUESTED", requestedAt: new Date() } });
    await auditAs(tx, actor, { action: "transfer.request", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId, before: { status: "DRAFT" }, after: { status: "REQUESTED" } });
  });
}

export async function approveTransfer(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inventory.count.approve");
  await getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.fromWarehouseId);
    if (transfer.status !== "REQUESTED") throw new DomainError("invalidState");
    await tx.stockTransfer.update({ where: { id }, data: { status: "APPROVED", approvedAt: new Date(), approvedById: actor.id } });
    await auditAs(tx, actor, { action: "transfer.approve", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId, before: { status: "REQUESTED" }, after: { status: "APPROVED" } });
  });
}

export async function cancelTransfer(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inventory.transfer.manage");
  await getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.fromWarehouseId);
    if (transfer.status !== "DRAFT" && transfer.status !== "REQUESTED" && transfer.status !== "APPROVED") throw new DomainError("invalidState");
    await tx.stockTransfer.update({ where: { id }, data: { status: "CANCELLED" } });
    await auditAs(tx, actor, { action: "transfer.cancel", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId, before: { status: transfer.status }, after: { status: "CANCELLED" } });
  });
}

/** Take the stock out of the source warehouse, choosing lots and bins by FEFO/FIFO. All lines or none. */
export async function shipTransfer(actor: Actor, id: string): Promise<{ transferNumber: string; units: number }> {
  requireCan(actor, "inventory.transfer.manage");

  return getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.fromWarehouseId);
    if (transfer.status !== "APPROVED") throw new DomainError("invalidState");

    const now = new Date();
    const today = todayInDili(now);
    let units = new Prisma.Decimal(0);
    const shipped: { sku: string; batchId: string; fromBin: string; qty: string; unitCost: string }[] = [];
    let nextLineNo = Math.max(...transfer.lines.map((l) => l.lineNo)) + 1;

    // Fixed order (by SKU) so two shipments sharing SKUs lock balances and valuations in the same order.
    const ordered = [...transfer.lines].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.lineNo - b.lineNo);
    for (const line of ordered) {
      if (line.sku.trackingType === "SERIAL") throw new DomainError("transferSerialUnsupported", { sku: line.sku.code });

      // Valuation before balances: the system-wide lock order (see lockValuation).
      await lockValuation(tx, transfer.fromWarehouseId, line.skuId);
      const candidates = await loadAllocatableBalances(tx, transfer.fromWarehouseId, line.skuId);
      const plan = planAllocation(candidates, line.qtyRequested.toNumber(), { strategy: line.sku.allocationStrategy, today });
      if (plan.shortfall > 0) throw new DomainError("transferShortage", { sku: line.sku.code, max: Math.floor(plan.allocated) });

      for (const [index, part] of plan.lines.entries()) {
        const qty = new Prisma.Decimal(part.qty);
        const issued = await valuationIssueValue(tx, {
          warehouseId: transfer.fromWarehouseId, skuId: line.skuId, method: line.sku.costingMethod, qty,
        });
        await postMovement(tx, {
          warehouseId: transfer.fromWarehouseId, binId: part.binId, skuId: line.skuId, batchId: part.batchId, status: "AVAILABLE",
          qty: qty.neg(), type: "TRANSFER_OUT", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
          performedById: actor.id, unitCost: issued.unitCost, valueChange: issued.value.neg(), occurredAt: now, correlationId: randomUUID(),
        });

        // The first part keeps the line; further parts (another lot or bin) become new lines, so the
        // requested quantities still add up to what was asked for.
        if (index === 0) {
          await tx.stockTransferLine.update({ where: { id: line.id }, data: { batchId: part.batchId, fromBinId: part.binId, qtyRequested: qty, qtyShipped: qty } });
        } else {
          await tx.stockTransferLine.create({
            data: { transferId: transfer.id, lineNo: nextLineNo++, skuId: line.skuId, batchId: part.batchId, fromBinId: part.binId, qtyRequested: qty, qtyShipped: qty },
          });
        }
        units = units.add(qty);
        shipped.push({ sku: line.sku.code, batchId: part.batchId, fromBin: part.binId, qty: qty.toString(), unitCost: issued.unitCost.toString() });
      }
    }

    await tx.stockTransfer.update({ where: { id }, data: { status: "IN_TRANSIT", shippedAt: now } });
    await enqueueEvent(tx, {
      aggregateType: "StockTransfer",
      aggregateId: transfer.id,
      eventType: "transfer.shipped",
      dedupeKey: `transfer.shipped:${transfer.id}`,
      warehouseId: transfer.fromWarehouseId,
      correlationId: transfer.transferNumber,
      payload: { transferNumber: transfer.transferNumber, from: transfer.fromWarehouse.code, to: transfer.toWarehouse.code, shippedAt: now.toISOString(), lines: shipped },
    });
    await auditAs(tx, actor, {
      action: "transfer.ship", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId,
      before: { status: "APPROVED" }, after: { status: "IN_TRANSIT", units: units.toString() },
    });
    return { transferNumber: transfer.transferNumber, units: units.toNumber() };
  });
}

export interface TransferReceiptInput {
  lineId: string;
  qty: number;
  /** Scanned bin label or typed bin code in the destination warehouse. */
  binCode: string;
}

/**
 * Book arriving goods into destination bins. May be done in several goes; the transfer is RECEIVED when every
 * shipped unit has arrived. Each unit enters the destination at the cost it left the source with.
 */
export async function receiveTransfer(actor: Actor, id: string, receipts: TransferReceiptInput[]): Promise<{ status: "PARTIALLY_RECEIVED" | "RECEIVED"; units: number }> {
  requireCan(actor, "inventory.transfer.manage");
  const wanted = receipts.filter((r) => r.qty !== 0);
  if (wanted.length === 0) throw new DomainError("nothingToReceive");
  if (wanted.some((r) => !isValidQuantity(r.qty))) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.toWarehouseId);
    if (transfer.status !== "IN_TRANSIT" && transfer.status !== "PARTIALLY_RECEIVED") throw new DomainError("invalidState");

    const now = new Date();
    let units = new Prisma.Decimal(0);
    const arrived: { sku: string; bin: string; qty: string }[] = [];
    const lineById = new Map(transfer.lines.map((l) => [l.id, l]));

    // Resolve and validate everything before the first posting, then post in a fixed order.
    const resolved = [] as { line: (typeof transfer.lines)[number]; bin: NonNullable<Awaited<ReturnType<typeof resolveBin>>>; qty: Prisma.Decimal }[];
    const taking = new Map<string, Prisma.Decimal>();
    for (const receipt of wanted) {
      const line = lineById.get(receipt.lineId);
      if (!line) throw new DomainError("notFound");
      const qty = new Prisma.Decimal(receipt.qty);
      const already = taking.get(line.id) ?? new Prisma.Decimal(0);
      if (line.qtyReceived.add(already).add(qty).gt(line.qtyShipped)) {
        throw new DomainError("transferOverReceipt", { sku: line.sku.code, max: line.qtyShipped.sub(line.qtyReceived).toNumber() });
      }
      taking.set(line.id, already.add(qty));
      const bin = await resolveBin(tx, transfer.toWarehouseId, receipt.binCode);
      if (!bin) throw new DomainError("binNotFound");
      resolved.push({ line, bin, qty });
    }
    // Bins first (two receipts into the same bins always lock them in the same order), then SKU.
    resolved.sort((a, b) => a.bin.id.localeCompare(b.bin.id) || a.line.skuId.localeCompare(b.line.skuId) || a.line.lineNo - b.line.lineNo);
    const arrivedSoFar = new Map<string, Prisma.Decimal>();

    for (const { line, bin, qty } of resolved) {
      await tx.$queryRaw`SELECT 1 FROM bins WHERE id = ${bin.id}::uuid FOR UPDATE`;
      await assertBinAccepts(tx, { bin, sku: line.sku, qty: qty.toNumber(), stockStatus: "AVAILABLE" });

      // What the units left with, read back from the source warehouse's ledger row for this very line.
      const out = await tx.stockLedger.findFirst({
        where: { referenceType: "STOCK_TRANSFER", referenceId: transfer.id, movementType: "TRANSFER_OUT", skuId: line.skuId, batchId: line.batchId, binId: line.fromBinId },
        select: { unitCost: true, valueChange: true },
      });
      const unitCost = out?.unitCost ?? line.sku.standardCost;
      // The exact value that left, shared out pro rata so the destination gains precisely what the source lost
      // (a 4-decimal unit cost alone would drift by cents on big quantities). The shares telescope: they always add up.
      let lineValue: Prisma.Decimal | undefined;
      if (out?.valueChange) {
        const total = out.valueChange.abs();
        const before = line.qtyReceived.add(arrivedSoFar.get(line.id) ?? 0);
        const reached = before.add(qty);
        const upTo = (q: Prisma.Decimal) => (q.gte(line.qtyShipped) ? total : total.mul(q).div(line.qtyShipped).toDecimalPlaces(2));
        lineValue = upTo(reached).sub(upTo(before));
        arrivedSoFar.set(line.id, reached.sub(line.qtyReceived));
      }

      await valuationReceive(tx, {
        warehouseId: transfer.toWarehouseId, skuId: line.skuId, method: line.sku.costingMethod, batchId: line.batchId,
        qty, unitCost, receivedAt: now, lineValue,
      });
      await postMovement(tx, {
        warehouseId: transfer.toWarehouseId, binId: bin.id, skuId: line.skuId, batchId: line.batchId, status: "AVAILABLE",
        qty, type: "TRANSFER_IN", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
        performedById: actor.id, unitCost, valueChange: lineValue, occurredAt: now, correlationId: randomUUID(),
      });
      await tx.stockTransferLine.update({ where: { id: line.id }, data: { qtyReceived: { increment: qty }, toBinId: bin.id } });
      units = units.add(qty);
      arrived.push({ sku: line.sku.code, bin: bin.code, qty: qty.toString() });
    }

    const after = await tx.stockTransferLine.findMany({ where: { transferId: transfer.id }, select: { qtyShipped: true, qtyReceived: true } });
    const complete = after.every((l) => l.qtyReceived.gte(l.qtyShipped));
    const status = complete ? "RECEIVED" : "PARTIALLY_RECEIVED";
    await tx.stockTransfer.update({ where: { id }, data: { status, ...(complete ? { receivedAt: now } : {}) } });

    await enqueueEvent(tx, {
      aggregateType: "StockTransfer",
      aggregateId: transfer.id,
      eventType: "transfer.received",
      // One event per receipt, named by the cumulative quantity received so far: a replay of the same receipt cannot duplicate.
      dedupeKey: `transfer.received:${transfer.id}:${after.reduce((s, l) => s.add(l.qtyReceived), new Prisma.Decimal(0)).toString()}`,
      warehouseId: transfer.toWarehouseId,
      correlationId: transfer.transferNumber,
      payload: { transferNumber: transfer.transferNumber, status, receivedAt: now.toISOString(), lines: arrived },
    });
    await auditAs(tx, actor, {
      action: "transfer.receive", entityType: "StockTransfer", entityId: id, warehouseId: transfer.toWarehouseId,
      before: { status: transfer.status }, after: { status, units: units.toString() },
    });
    return { status, units: units.toNumber() };
  });
}
