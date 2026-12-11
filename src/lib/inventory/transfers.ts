import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts, getInterUnitMarkup } from "../accounting";
import { todayInDili } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";

const canUseWarehouse = (actor: Actor, warehouseId: string) => actor.allWarehouses || actor.warehouseIds.includes(warehouseId);
import { assertBinAccepts } from "../inbound/putaway";
import { resolveLinkedSkus, saveSkuLink } from "../master-data/sku-units";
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
 *
 * A transfer to a warehouse of ANOTHER business unit is an inter-unit transfer: a sale between two companies of the
 * group. Each line enters the receiving unit as that unit's SKU with the same code (SKUs are separate per unit), in a
 * lot of the same number. It is priced when shipped: the cost that left the source plus the markup in force when the
 * transfer was created (finance.interunit.markup_percent). Shipping books the sale in the sender's journals (cost of
 * goods sold, intercompany receivable and sales); each receipt books the purchase in the receiver's (inventory at the
 * transfer price against intercompany payable).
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
      lines: {
        orderBy: { lineNo: "asc" },
        include: { sku: true, toSku: true, returnOfLine: { select: { id: true, transferId: true, skuId: true, batchId: true, fromBinId: true, qtyShipped: true, lineValue: true } } },
      },
      fromWarehouse: { select: { id: true, code: true } },
      toWarehouse: { select: { id: true, code: true } },
      returnOf: { select: { transferNumber: true } },
      fromBusinessUnit: { select: { code: true } },
      toBusinessUnit: { select: { code: true } },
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
    const select = { id: true, code: true, businessUnitId: true, businessUnit: { select: { code: true, isActive: true } } } as const;
    const from = await tx.warehouse.findFirst({ where: { id: input.fromWarehouseId, isActive: true }, select });
    const to = await tx.warehouse.findFirst({ where: { id: input.toWarehouseId, isActive: true }, select });
    if (!from || !to || !to.businessUnit.isActive) throw new DomainError("warehouseRequired");
    const interUnit = from.businessUnitId !== to.businessUnitId;

    const skus = await tx.sku.findMany({
      where: { id: { in: input.lines.map((l) => l.skuId) }, status: "ACTIVE" },
      include: { batches: { where: { isDefault: true }, select: { id: true } } },
    });
    if (skus.length !== input.lines.length) throw new DomainError("poInactiveSku");
    if (skus.some((s) => s.businessUnitId !== from.businessUnitId)) throw new DomainError("businessUnitMismatch");
    // Serial numbers would have to be picked and moved one by one; that screen does not exist yet.
    const serial = skus.find((s) => s.trackingType === "SERIAL");
    if (serial) throw new DomainError("transferSerialUnsupported", { sku: serial.code });

    // Inter-unit: every SKU needs its partner in the receiving unit (a saved link, else the same code).
    const targets = new Map<string, string>();
    if (interUnit) {
      const twins = await resolveLinkedSkus(tx, skus, to.businessUnitId);
      for (const sku of skus) {
        const twin = twins.get(sku.id);
        if (!twin || twin.status !== "ACTIVE") throw new DomainError("interUnitSkuMissing", { sku: sku.code, unit: to.businessUnit.code });
        if (twin.trackingType === "SERIAL") throw new DomainError("transferSerialUnsupported", { sku: sku.code });
        targets.set(sku.id, twin.id);
      }
    }
    const markupPercent = interUnit ? await getInterUnitMarkup(tx) : new Prisma.Decimal(0);

    const now = new Date();
    const transfer = await tx.stockTransfer.create({
      data: {
        transferNumber: await nextNumber(tx, "TR", from.code, now),
        fromWarehouseId: from.id,
        toWarehouseId: to.id,
        kind: interUnit ? "INTER_UNIT" : "INTERNAL",
        markupPercent,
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
            return { lineNo: i + 1, skuId: line.skuId, batchId: placeholder.id, toSkuId: targets.get(line.skuId) ?? null, qtyRequested: new Prisma.Decimal(line.qty) };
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
      after: {
        transferNumber: transfer.transferNumber, to: to.code, lines: input.lines.length, status: input.submit ? "REQUESTED" : "DRAFT",
        ...(interUnit ? { kind: "INTER_UNIT", toUnit: to.businessUnit.code, markupPercent: markupPercent.toString() } : {}),
      },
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
    // A request from the receiving unit is approved with its mapping (approveTransferRequest).
    if (transfer.lines.length === 0) throw new DomainError("transferNeedsLines");
    await tx.stockTransfer.update({ where: { id }, data: { status: "APPROVED", approvedAt: new Date(), approvedById: actor.id } });
    await auditAs(tx, actor, { action: "transfer.approve", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId, before: { status: "REQUESTED" }, after: { status: "APPROVED" } });
  });
}

export async function cancelTransfer(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inventory.transfer.manage");
  await getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    // The receiving unit may withdraw its own request until the sender has approved it.
    const byReceiver = transfer.requestedByReceiver && transfer.status === "REQUESTED" && canUseWarehouse(actor, transfer.toWarehouseId);
    if (!byReceiver) requireWarehouse(actor, transfer.fromWarehouseId);
    if (transfer.status !== "DRAFT" && transfer.status !== "REQUESTED" && transfer.status !== "APPROVED") throw new DomainError("invalidState");
    await tx.stockTransfer.update({ where: { id }, data: { status: "CANCELLED" } });
    await auditAs(tx, actor, { action: "transfer.cancel", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId, before: { status: transfer.status }, after: { status: "CANCELLED" } });
  });
}

/**
 * The lot of the receiving unit's SKU that a source lot becomes: the SKU's default lot for untracked stock, otherwise
 * the lot with the same number (created with the same dates when it does not exist yet).
 */
async function targetBatch(tx: Tx, sourceBatchId: string, toSkuId: string): Promise<string> {
  const source = await tx.batch.findUniqueOrThrow({ where: { id: sourceBatchId } });
  if (source.isDefault) {
    const fallback = await tx.batch.findFirst({ where: { skuId: toSkuId, isDefault: true }, select: { id: true } });
    if (!fallback) throw new DomainError("invalidState");
    return fallback.id;
  }
  const batch = await tx.batch.upsert({
    where: { skuId_batchNo: { skuId: toSkuId, batchNo: source.batchNo } },
    update: {},
    // The supplier is the sending unit's, so it stays behind; its lot number is kept for tracing.
    create: {
      skuId: toSkuId, batchNo: source.batchNo, supplierLotNo: source.supplierLotNo, manufactureDate: source.manufactureDate,
      expiryDate: source.expiryDate, status: source.status, receivedAt: source.receivedAt, notes: source.notes,
    },
    select: { id: true },
  });
  return batch.id;
}

/**
 * The part of `total` that belongs to the units from `before` up to `reached` out of `shipped`, so successive receipts
 * of one line always add up to exactly `total` (the last one takes the remainder).
 */
function shareOf(total: Prisma.Decimal, shipped: Prisma.Decimal, before: Prisma.Decimal, reached: Prisma.Decimal): Prisma.Decimal {
  const upTo = (q: Prisma.Decimal) => (q.gte(shipped) ? total : total.mul(q).div(shipped).toDecimalPlaces(2));
  return upTo(reached).sub(upTo(before));
}

/** Bins holding a return line's lot in the line's condition, locked, taken bin by bin until the quantity is covered. */
async function returnParts(
  tx: Tx,
  warehouseId: string,
  line: { skuId: string; batchId: string; stockStatus: string; qtyRequested: Prisma.Decimal; sku: { code: string } },
): Promise<{ binId: string; batchId: string; qty: number }[]> {
  const rows = await tx.$queryRaw<{ bin_id: string; available: Prisma.Decimal }[]>`
    SELECT b."binId"::text AS bin_id, b."qtyOnHand" - b."qtyAllocated" AS available
      FROM stock_balances b JOIN bins bn ON bn.id = b."binId"
     WHERE b."warehouseId" = ${warehouseId}::uuid AND b."skuId" = ${line.skuId}::uuid AND b."batchId" = ${line.batchId}::uuid
       AND b.status::text = ${line.stockStatus} AND b."qtyOnHand" > b."qtyAllocated"
     ORDER BY bn.code, b.id
       FOR UPDATE OF b`;
  let left = line.qtyRequested;
  const parts: { binId: string; batchId: string; qty: number }[] = [];
  for (const row of rows) {
    if (left.lte(0)) break;
    const take = Prisma.Decimal.min(left, new Prisma.Decimal(row.available));
    parts.push({ binId: row.bin_id, batchId: line.batchId, qty: take.toNumber() });
    left = left.sub(take);
  }
  if (left.gt(0)) throw new DomainError("transferShortage", { sku: line.sku.code, max: Math.floor(line.qtyRequested.sub(left).toNumber()) });
  return parts;
}

/**
 * What returning `qty` more of a line is worth: its exact share of the original line's value, counted from the units
 * already sent back. Returns take the received units from the front, a claim the missing ones from the back, so a full
 * return and a claim together come to exactly what was booked (a 4-decimal unit price alone would leave cents behind).
 */
async function returnShare(
  tx: Tx,
  line: { unitPrice: Prisma.Decimal | null; returnOfLine: { id: string; qtyShipped: Prisma.Decimal; lineValue: Prisma.Decimal | null } | null },
  qty: Prisma.Decimal,
): Promise<Prisma.Decimal> {
  const origin = line.returnOfLine;
  if (!origin?.lineValue || origin.qtyShipped.lte(0)) return line.unitPrice!.mul(qty).toDecimalPlaces(2);
  const sent = await tx.stockTransferLine.aggregate({ where: { returnOfLineId: origin.id }, _sum: { qtyShipped: true } });
  const before = sent._sum.qtyShipped ?? new Prisma.Decimal(0);
  return shareOf(origin.lineValue, origin.qtyShipped, before, before.add(qty));
}

/** What a returned line cost the seller when it was sold: the original shipment's ledger row for that line. */
async function originalCost(
  tx: Tx,
  line: { qtyShipped: Prisma.Decimal; returnOfLine: { transferId: string; skuId: string; batchId: string; fromBinId: string | null } | null },
): Promise<{ unitCost: Prisma.Decimal; valueChange: Prisma.Decimal } | null> {
  const origin = line.returnOfLine;
  if (!origin) throw new DomainError("invalidState");
  const out = await tx.stockLedger.findFirst({
    where: { referenceType: "STOCK_TRANSFER", referenceId: origin.transferId, movementType: "TRANSFER_OUT", skuId: origin.skuId, batchId: origin.batchId, binId: origin.fromBinId },
    select: { unitCost: true },
  });
  if (!out?.unitCost) return null;
  return { unitCost: out.unitCost, valueChange: out.unitCost.mul(line.qtyShipped).toDecimalPlaces(2) };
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
    const interUnit = transfer.kind === "INTER_UNIT";
    // A return sends goods back to the unit that sold them, at the price they were bought for.
    const isReturn = transfer.returnOfId !== null;
    const factor = new Prisma.Decimal(1).add(transfer.markupPercent.div(100));
    let costTotal = new Prisma.Decimal(0);
    let saleTotal = new Prisma.Decimal(0);
    const shipped: { sku: string; batchId: string; fromBin: string; qty: string; unitCost: string; unitPrice?: string }[] = [];
    let nextLineNo = Math.max(...transfer.lines.map((l) => l.lineNo)) + 1;

    // Fixed order (by SKU) so two shipments sharing SKUs lock balances and valuations in the same order.
    const ordered = [...transfer.lines].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.lineNo - b.lineNo);
    for (const line of ordered) {
      if (line.sku.trackingType === "SERIAL") throw new DomainError("transferSerialUnsupported", { sku: line.sku.code });
      if (interUnit && (!line.toSku || line.toSku.status !== "ACTIVE")) {
        throw new DomainError("interUnitSkuMissing", { sku: line.sku.code, unit: transfer.toBusinessUnit.code });
      }

      if (isReturn && !line.unitPrice) throw new DomainError("invalidState");

      // Valuation before balances: the system-wide lock order (see lockValuation).
      await lockValuation(tx, transfer.fromWarehouseId, line.skuId);
      let parts: { binId: string; batchId: string; qty: number }[];
      if (isReturn) {
        // A return takes the very lot that came in, in the condition it is in now (damaged stock goes back too).
        parts = await returnParts(tx, transfer.fromWarehouseId, line);
      } else {
        const candidates = await loadAllocatableBalances(tx, transfer.fromWarehouseId, line.skuId);
        const plan = planAllocation(candidates, line.qtyRequested.toNumber(), { strategy: line.sku.allocationStrategy, today });
        if (plan.shortfall > 0) throw new DomainError("transferShortage", { sku: line.sku.code, max: Math.floor(plan.allocated) });
        parts = plan.lines;
      }

      for (const [index, part] of parts.entries()) {
        const qty = new Prisma.Decimal(part.qty);
        const issued = await valuationIssueValue(tx, {
          warehouseId: transfer.fromWarehouseId, skuId: line.skuId, method: line.sku.costingMethod, qty,
        });
        await postMovement(tx, {
          warehouseId: transfer.fromWarehouseId, binId: part.binId, skuId: line.skuId, batchId: part.batchId, status: line.stockStatus,
          qty: qty.neg(), type: "TRANSFER_OUT", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
          performedById: actor.id, unitCost: issued.unitCost, valueChange: issued.value.neg(), occurredAt: now, correlationId: randomUUID(),
        });

        // Inter-unit: priced at what left plus the markup, and bound to the receiving SKU's lot.
        const cost = issued.value.toDecimalPlaces(2);
        // A return line split over several bins keeps, on every part, what makes it a return: the seller's SKU and
        // lot, the condition and the original line (so it can be received, valued and counted against what came in).
        const priced = isReturn
          ? {
              lineValue: await returnShare(tx, line, qty), unitPrice: line.unitPrice!,
              toSkuId: line.toSkuId, toBatchId: line.toBatchId, stockStatus: line.stockStatus, returnOfLineId: line.returnOfLineId,
            }
          : interUnit
          ? {
              toSkuId: line.toSkuId,
              toBatchId: await targetBatch(tx, part.batchId, line.toSkuId!),
              lineValue: cost.mul(factor).toDecimalPlaces(2),
              unitPrice: cost.mul(factor).div(qty).toDecimalPlaces(4),
            }
          : {};
        costTotal = costTotal.add(cost);
        saleTotal = saleTotal.add(priced.lineValue ?? 0);

        // The first part keeps the line; further parts (another lot or bin) become new lines, so the
        // requested quantities still add up to what was asked for.
        if (index === 0) {
          await tx.stockTransferLine.update({ where: { id: line.id }, data: { batchId: part.batchId, fromBinId: part.binId, qtyRequested: qty, qtyShipped: qty, ...priced } });
        } else {
          await tx.stockTransferLine.create({
            data: { transferId: transfer.id, lineNo: nextLineNo++, skuId: line.skuId, batchId: part.batchId, fromBinId: part.binId, qtyRequested: qty, qtyShipped: qty, ...priced },
          });
        }
        units = units.add(qty);
        shipped.push({
          sku: line.sku.code, batchId: part.batchId, fromBin: part.binId, qty: qty.toString(), unitCost: issued.unitCost.toString(),
          ...(priced.unitPrice ? { unitPrice: priced.unitPrice.toString() } : {}),
        });
      }
    }

    await tx.stockTransfer.update({ where: { id }, data: { status: "IN_TRANSIT", shippedAt: now } });

    if (isReturn && (costTotal.gt(0) || saleTotal.gt(0))) {
      // The returning unit's books: it owes the seller less by the price it paid, and the goods leave at what they
      // cost it; any difference between the two is an inventory adjustment.
      const gl = await getGlAccounts(tx);
      const to = transfer.toBusinessUnit.code;
      const difference = saleTotal.sub(costTotal);
      await createJournalEntry(tx, {
        type: "INTER_UNIT_RETURN", warehouseId: transfer.fromWarehouseId, warehouseCode: transfer.fromWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber, counterpartyUnitId: transfer.toBusinessUnitId,
        description: `Return ${transfer.transferNumber} to ${to}`, at: now,
        lines: [
          { account: gl.intercompanyPayable, debit: saleTotal, description: `Returned to ${to}` },
          { account: gl.inventory, credit: costTotal, description: `Stock out ${transfer.transferNumber}` },
          ...(difference.gt(0) ? [{ account: gl.adjustment, credit: difference, description: "Return above cost" }] : []),
          ...(difference.lt(0) ? [{ account: gl.adjustment, debit: difference.neg(), description: "Return below cost" }] : []),
        ],
      });
    } else if (interUnit && (costTotal.gt(0) || saleTotal.gt(0))) {
      // The sender's books: the goods leave at cost and are sold to the other unit at the transfer price.
      const gl = await getGlAccounts(tx);
      const to = transfer.toBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_SALE", warehouseId: transfer.fromWarehouseId, warehouseCode: transfer.fromWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber, counterpartyUnitId: transfer.toBusinessUnitId,
        description: `Inter-unit sale ${transfer.transferNumber} to ${to}`, at: now,
        lines: [
          { account: gl.cogs, debit: costTotal, description: `Cost of ${transfer.transferNumber}` },
          { account: gl.inventory, credit: costTotal, description: `Stock out ${transfer.transferNumber}` },
          { account: gl.intercompanyReceivable, debit: saleTotal, description: `Due from ${to}` },
          { account: gl.intercompanySales, credit: saleTotal, description: `Sale to ${to}` },
        ],
      });
    }

    await enqueueEvent(tx, {
      aggregateType: "StockTransfer",
      aggregateId: transfer.id,
      eventType: "transfer.shipped",
      dedupeKey: `transfer.shipped:${transfer.id}`,
      warehouseId: transfer.fromWarehouseId,
      correlationId: transfer.transferNumber,
      payload: {
        transferNumber: transfer.transferNumber, kind: transfer.kind, from: transfer.fromWarehouse.code, to: transfer.toWarehouse.code,
        ...(interUnit ? { fromUnit: transfer.fromBusinessUnit.code, toUnit: transfer.toBusinessUnit.code, markupPercent: transfer.markupPercent.toString(), value: saleTotal.toFixed(2) } : {}),
        ...(transfer.returnOf ? { returnOf: transfer.returnOf.transferNumber } : {}),
        shippedAt: now.toISOString(), lines: shipped,
      },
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
 * shipped unit has arrived. Each unit enters the destination at the cost it left the source with; an inter-unit line
 * enters as the receiving unit's SKU and lot, at the transfer price.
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
    const interUnit = transfer.kind === "INTER_UNIT";
    const isReturn = transfer.returnOfId !== null;
    let units = new Prisma.Decimal(0);
    let purchased = new Prisma.Decimal(0);
    // Returns: what comes back at the seller's original cost, and the price it is credited at.
    let returnedPrice = new Prisma.Decimal(0);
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
      // What the stock becomes here: the same SKU and lot, or (inter-unit) the receiving unit's SKU and lot.
      const sku = interUnit ? line.toSku : line.sku;
      const batchId = interUnit ? line.toBatchId : line.batchId;
      if (!sku || !batchId) throw new DomainError("invalidState");

      await tx.$queryRaw`SELECT 1 FROM bins WHERE id = ${bin.id}::uuid FOR UPDATE`;
      // Only returns carry another condition; createReturnTransfer admits AVAILABLE, DAMAGED and QUARANTINE.
      const condition = line.stockStatus as "AVAILABLE" | "DAMAGED" | "QUARANTINE";
      await assertBinAccepts(tx, { bin, sku, qty: qty.toNumber(), stockStatus: condition });

      // What the units are worth: the transfer price (inter-unit), else what they left with, read back from the
      // source warehouse's ledger row for this very line. A return comes back at what the goods cost the seller when
      // it sold them, read from the original shipment.
      const out = isReturn
        ? await originalCost(tx, line)
        : interUnit
        ? { unitCost: line.unitPrice, valueChange: line.lineValue }
        : await tx.stockLedger.findFirst({
            where: { referenceType: "STOCK_TRANSFER", referenceId: transfer.id, movementType: "TRANSFER_OUT", skuId: line.skuId, batchId: line.batchId, binId: line.fromBinId },
            select: { unitCost: true, valueChange: true },
          });
      const unitCost = out?.unitCost ?? sku.standardCost;
      // The exact value, shared out pro rata so the destination gains precisely what was shipped (a 4-decimal unit
      // cost alone would drift by cents on big quantities). The shares telescope: they always add up.
      const before = line.qtyReceived.add(arrivedSoFar.get(line.id) ?? 0);
      const reached = before.add(qty);
      arrivedSoFar.set(line.id, reached.sub(line.qtyReceived));
      const share = (total: Prisma.Decimal) => shareOf(total, line.qtyShipped, before, reached);
      const lineValue = out?.valueChange ? share(out.valueChange.abs()) : undefined;
      if (isReturn) returnedPrice = returnedPrice.add(share(line.lineValue ?? new Prisma.Decimal(0)));

      await valuationReceive(tx, {
        warehouseId: transfer.toWarehouseId, skuId: sku.id, method: sku.costingMethod, batchId,
        qty, unitCost, receivedAt: now, lineValue,
      });
      purchased = purchased.add(lineValue ?? unitCost.mul(qty).toDecimalPlaces(2));
      await postMovement(tx, {
        warehouseId: transfer.toWarehouseId, binId: bin.id, skuId: sku.id, batchId, status: line.stockStatus,
        qty, type: "TRANSFER_IN", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
        performedById: actor.id, unitCost, valueChange: lineValue, occurredAt: now, correlationId: randomUUID(),
      });
      await tx.stockTransferLine.update({ where: { id: line.id }, data: { qtyReceived: { increment: qty }, toBinId: bin.id } });
      units = units.add(qty);
      arrived.push({ sku: line.sku.code, bin: bin.code, qty: qty.toString() });
    }

    if (isReturn && (purchased.gt(0) || returnedPrice.gt(0))) {
      // The seller's books: the sale is undone. The goods are back in stock at their original cost, and the buyer
      // owes the price no more.
      const gl = await getGlAccounts(tx);
      const from = transfer.fromBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_RETURN", warehouseId: transfer.toWarehouseId, warehouseCode: transfer.toWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber, counterpartyUnitId: transfer.fromBusinessUnitId,
        description: `Return ${transfer.transferNumber} from ${from}`, at: now,
        lines: [
          { account: gl.inventory, debit: purchased, description: `Stock back ${transfer.transferNumber}` },
          { account: gl.cogs, credit: purchased, description: `Cost of return ${transfer.transferNumber}` },
          { account: gl.intercompanySales, debit: returnedPrice, description: `Return from ${from}` },
          { account: gl.intercompanyReceivable, credit: returnedPrice, description: `Credited to ${from}` },
        ],
      });
    } else if (interUnit && purchased.gt(0)) {
      // The receiver's books: the goods come in at the transfer price, owed to the sending unit.
      const gl = await getGlAccounts(tx);
      const from = transfer.fromBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_PURCHASE", warehouseId: transfer.toWarehouseId, warehouseCode: transfer.toWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber, counterpartyUnitId: transfer.fromBusinessUnitId,
        description: `Inter-unit purchase ${transfer.transferNumber} from ${from}`, at: now,
        lines: [
          { account: gl.inventory, debit: purchased, description: `Stock in ${transfer.transferNumber}` },
          { account: gl.intercompanyPayable, credit: purchased, description: `Due to ${from}` },
        ],
      });
    }

    const after = await tx.stockTransferLine.findMany({ where: { transferId: transfer.id }, select: { qtyShipped: true, qtyReceived: true, qtyMissing: true } });
    const complete = after.every((l) => l.qtyReceived.add(l.qtyMissing).gte(l.qtyShipped));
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
      payload: {
        transferNumber: transfer.transferNumber, status, receivedAt: now.toISOString(), lines: arrived,
        ...(transfer.returnOf ? { returnOf: transfer.returnOf.transferNumber } : {}),
      },
    });
    await auditAs(tx, actor, {
      action: "transfer.receive", entityType: "StockTransfer", entityId: id, warehouseId: transfer.toWarehouseId,
      before: { status: transfer.status }, after: { status, units: units.toString() },
    });
    return { status, units: units.toNumber() };
  });
}

// ── requests from the receiving unit ──────────────────────────────────────────────────────────────────────────

export interface CreateTransferRequestInput {
  /** The other unit's warehouse that should send the goods. */
  fromWarehouseId: string;
  /** The requester's own warehouse. */
  toWarehouseId: string;
  notes: string | null;
  /** The requester's OWN SKUs; the sending unit maps them to its SKUs when it approves. */
  lines: { skuId: string; qty: number }[];
}

/**
 * The receiving unit asks another unit for goods, in its own SKUs. The request waits (REQUESTED) for the sending unit,
 * which maps every line to one of its SKUs and approves (approveTransferRequest); from there it is an ordinary
 * inter-unit transfer, shipped by the sender and received by the requester.
 */
export async function createTransferRequest(actor: Actor, input: CreateTransferRequestInput): Promise<{ id: string; transferNumber: string }> {
  requireCan(actor, "inventory.transfer.manage");
  requireWarehouse(actor, input.toWarehouseId);
  if (input.lines.length === 0) throw new DomainError("transferNeedsLines");
  if (input.lines.length > MAX_LINES) throw new DomainError("poLineInvalid");
  if (new Set(input.lines.map((l) => l.skuId)).size !== input.lines.length) throw new DomainError("poDuplicateSku");
  if (input.lines.some((l) => !isValidQuantity(l.qty))) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const select = { id: true, code: true, businessUnitId: true, businessUnit: { select: { code: true, isActive: true } } } as const;
    const from = await tx.warehouse.findFirst({ where: { id: input.fromWarehouseId, isActive: true }, select });
    const to = await tx.warehouse.findFirst({ where: { id: input.toWarehouseId, isActive: true }, select });
    if (!from || !to || !from.businessUnit.isActive) throw new DomainError("warehouseRequired");
    if (from.businessUnitId === to.businessUnitId) throw new DomainError("transferRequestSameUnit");

    const skus = await tx.sku.findMany({ where: { id: { in: input.lines.map((l) => l.skuId) }, status: "ACTIVE" }, select: { id: true, code: true, businessUnitId: true, trackingType: true } });
    if (skus.length !== input.lines.length) throw new DomainError("poInactiveSku");
    if (skus.some((s) => s.businessUnitId !== to.businessUnitId)) throw new DomainError("businessUnitMismatch");
    const serial = skus.find((s) => s.trackingType === "SERIAL");
    if (serial) throw new DomainError("transferSerialUnsupported", { sku: serial.code });

    const now = new Date();
    const transfer = await tx.stockTransfer.create({
      data: {
        transferNumber: await nextNumber(tx, "TR", from.code, now),
        fromWarehouseId: from.id,
        toWarehouseId: to.id,
        kind: "INTER_UNIT",
        markupPercent: await getInterUnitMarkup(tx),
        requestedByReceiver: true,
        status: "REQUESTED",
        requestedAt: now,
        notes: input.notes,
        createdById: actor.id,
      },
      select: { id: true, transferNumber: true },
    });
    await tx.stockTransferRequestLine.createMany({
      data: input.lines.map((line, i) => ({ transferId: transfer.id, lineNo: i + 1, skuId: line.skuId, qty: new Prisma.Decimal(line.qty) })),
    });
    await auditAs(tx, actor, {
      action: "transfer.request.create", entityType: "StockTransfer", entityId: transfer.id, warehouseId: to.id,
      after: { transferNumber: transfer.transferNumber, from: from.code, fromUnit: from.businessUnit.code, lines: input.lines.length },
    });
    await enqueueEvent(tx, {
      aggregateType: "StockTransfer", aggregateId: transfer.id, eventType: "transfer.requested", dedupeKey: `transfer.requested:${transfer.id}`,
      warehouseId: from.id, correlationId: transfer.transferNumber,
      payload: { transferNumber: transfer.transferNumber, from: from.code, to: to.code, fromUnit: from.businessUnit.code, toUnit: to.businessUnit.code, requestedAt: now.toISOString() },
    });
    return transfer;
  });
}

/** For every request line: the sender's SKU it should become (a saved link or the same code), when there is one. */
export async function suggestRequestMapping(transferId: string): Promise<Map<string, { id: string; code: string; name: string; linked: boolean }>> {
  const db = getDb();
  const transfer = await db.stockTransfer.findUnique({
    where: { id: transferId },
    select: { fromBusinessUnitId: true, requestLines: { select: { id: true, sku: { select: { id: true, code: true } } } } },
  });
  const result = new Map<string, { id: string; code: string; name: string; linked: boolean }>();
  if (!transfer?.fromBusinessUnitId) return result;
  const partners = await resolveLinkedSkus(db as unknown as Tx, transfer.requestLines.map((l) => l.sku), transfer.fromBusinessUnitId);
  for (const line of transfer.requestLines) {
    const partner = partners.get(line.sku.id);
    if (partner && partner.status === "ACTIVE") result.set(line.id, { id: partner.id, code: partner.code, name: partner.name, linked: partner.linked });
  }
  return result;
}

/**
 * The sending unit approves a request: each requested SKU is mapped to one of the sender's SKUs (by code), the mapping
 * is saved as a SKU link for the next request, and the transfer gets its lines and is APPROVED.
 */
export async function approveTransferRequest(actor: Actor, id: string, mapping: { requestLineId: string; skuCode: string }[]): Promise<void> {
  requireCan(actor, "inventory.count.approve");
  await getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.fromWarehouseId);
    if (!transfer.requestedByReceiver || transfer.status !== "REQUESTED" || transfer.lines.length > 0) throw new DomainError("invalidState");
    const fromUnitId = transfer.fromBusinessUnitId!;
    const requested = await tx.stockTransferRequestLine.findMany({ where: { transferId: id }, orderBy: { lineNo: "asc" }, include: { sku: { select: { id: true, code: true, businessUnitId: true } } } });

    const lines: { skuId: string; batchId: string; toSkuId: string; qty: Prisma.Decimal }[] = [];
    for (const request of requested) {
      const code = mapping.find((m) => m.requestLineId === request.id)?.skuCode.trim().toUpperCase();
      if (!code) throw new DomainError("transferRequestUnmapped", { sku: request.sku.code });
      const sku = await tx.sku.findUnique({
        where: { businessUnitId_code: { businessUnitId: fromUnitId, code } },
        select: { id: true, code: true, status: true, trackingType: true, businessUnitId: true, batches: { where: { isDefault: true }, select: { id: true } } },
      });
      if (!sku || sku.status !== "ACTIVE") throw new DomainError("skuNotFound", { sku: code });
      if (sku.trackingType === "SERIAL") throw new DomainError("transferSerialUnsupported", { sku: sku.code });
      if (lines.some((l) => l.skuId === sku.id)) throw new DomainError("poDuplicateSku");
      const placeholder = sku.batches[0];
      if (!placeholder) throw new DomainError("invalidState");
      await saveSkuLink(tx, sku, request.sku, actor.id);
      lines.push({ skuId: sku.id, batchId: placeholder.id, toSkuId: request.sku.id, qty: request.qty });
    }
    await tx.stockTransferLine.createMany({
      data: lines.map((l, i) => ({ transferId: id, lineNo: i + 1, skuId: l.skuId, batchId: l.batchId, toSkuId: l.toSkuId, qtyRequested: l.qty })),
    });
    await tx.stockTransfer.update({ where: { id }, data: { status: "APPROVED", approvedAt: new Date(), approvedById: actor.id } });
    await auditAs(tx, actor, {
      action: "transfer.request.approve", entityType: "StockTransfer", entityId: id, warehouseId: transfer.fromWarehouseId,
      before: { status: "REQUESTED" }, after: { status: "APPROVED", lines: lines.length },
    });
  });
}

// ── receipt through a GRN ──────────────────────────────────────────────────────────────────────────────────────

/** The sending unit as a supplier of the receiving unit (code = the sender's unit code), created the first time. */
async function intercompanySupplier(tx: Tx, receivingUnitId: string, sendingUnitId: string): Promise<string> {
  const sender = await tx.businessUnit.findUniqueOrThrow({ where: { id: sendingUnitId }, select: { code: true, name: true, legalName: true, taxId: true, currency: true } });
  const existing = await tx.supplier.findFirst({ where: { businessUnitId: receivingUnitId, code: sender.code }, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.supplier.create({
    data: {
      businessUnitId: receivingUnitId, code: sender.code, name: sender.legalName || sender.name, taxId: sender.taxId, currency: sender.currency,
      paymentTermsDays: 30, leadTimeDays: 1, notes: "Group company (inter-unit transfers)",
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Receive an inter-unit transfer the way a purchase is received: a GRN in the destination warehouse, the shipped goods
 * on the receiving dock as PENDING_QC at the transfer price, then QC and putaway on the GRN as usual. The sending unit
 * is the GRN's supplier. Only for a transfer nothing of which has been received into bins yet.
 */
export async function receiveTransferIntoGrn(actor: Actor, id: string): Promise<{ grnId: string; grnNumber: string }> {
  requireCan(actor, "inventory.transfer.manage");
  requireCan(actor, "inbound.receive");
  return getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.toWarehouseId);
    // A return is booked back into the seller's bins as it is (receiveTransfer), not bought in again.
    if (transfer.kind !== "INTER_UNIT" || transfer.returnOfId || transfer.status !== "IN_TRANSIT" || transfer.lines.some((l) => l.qtyReceived.gt(0))) throw new DomainError("invalidState");
    const existing = await tx.goodsReceipt.findUnique({ where: { stockTransferId: id }, select: { id: true } });
    if (existing) throw new DomainError("invalidState");

    const dock = await tx.bin.findFirst({
      where: { warehouseId: transfer.toWarehouseId, status: "ACTIVE", zone: { type: "RECEIVING", isActive: true } },
      orderBy: { code: "asc" },
      select: { id: true, code: true },
    });
    if (!dock) throw new DomainError("noReceivingBin");

    const now = new Date();
    const supplierId = await intercompanySupplier(tx, transfer.toBusinessUnitId!, transfer.fromBusinessUnitId!);
    const grn = await tx.goodsReceipt.create({
      data: {
        grnNumber: await nextNumber(tx, "GRN", transfer.toWarehouse.code, now),
        warehouseId: transfer.toWarehouseId, supplierId, stockTransferId: id, status: "QC_PENDING", receivingBinId: dock.id,
        deliveryNoteNo: transfer.transferNumber, receivedById: actor.id, receivedAt: now,
      },
      select: { id: true, grnNumber: true },
    });

    let purchased = new Prisma.Decimal(0);
    let units = new Prisma.Decimal(0);
    const ordered = [...transfer.lines].filter((l) => l.qtyShipped.gt(0)).sort((a, b) => (a.toSkuId ?? "").localeCompare(b.toSkuId ?? "") || a.lineNo - b.lineNo);
    for (const [index, line] of ordered.entries()) {
      const sku = line.toSku;
      if (!sku || !line.toBatchId || !line.unitPrice || !line.lineValue) throw new DomainError("invalidState");
      const grnLine = await tx.goodsReceiptLine.create({
        data: {
          goodsReceiptId: grn.id, lineNo: index + 1, skuId: sku.id, batchId: line.toBatchId,
          qtyExpected: line.qtyShipped, qtyReceived: line.qtyShipped, unitCost: line.unitPrice,
        },
        select: { id: true },
      });
      await valuationReceive(tx, {
        warehouseId: transfer.toWarehouseId, skuId: sku.id, method: sku.costingMethod, batchId: line.toBatchId,
        qty: line.qtyShipped, unitCost: line.unitPrice, receivedAt: now, lineValue: line.lineValue, goodsReceiptLineId: grnLine.id,
      });
      await postMovement(tx, {
        warehouseId: transfer.toWarehouseId, binId: dock.id, skuId: sku.id, batchId: line.toBatchId, status: "PENDING_QC",
        qty: line.qtyShipped, type: "TRANSFER_IN", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
        performedById: actor.id, unitCost: line.unitPrice, valueChange: line.lineValue, occurredAt: now, correlationId: randomUUID(),
      });
      await tx.stockTransferLine.update({ where: { id: line.id }, data: { qtyReceived: line.qtyShipped, toBinId: dock.id } });
      purchased = purchased.add(line.lineValue);
      units = units.add(line.qtyShipped);
    }
    if (ordered.length === 0) throw new DomainError("nothingToReceive");

    if (purchased.gt(0)) {
      const gl = await getGlAccounts(tx);
      const from = transfer.fromBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_PURCHASE", warehouseId: transfer.toWarehouseId, warehouseCode: transfer.toWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber, counterpartyUnitId: transfer.fromBusinessUnitId,
        description: `Inter-unit purchase ${transfer.transferNumber} from ${from} (${grn.grnNumber})`, at: now,
        lines: [
          { account: gl.inventory, debit: purchased, description: `Stock in ${grn.grnNumber}` },
          { account: gl.intercompanyPayable, credit: purchased, description: `Due to ${from}` },
        ],
      });
    }
    await tx.stockTransfer.update({ where: { id }, data: { status: "RECEIVED", receivedAt: now } });
    await enqueueEvent(tx, {
      aggregateType: "StockTransfer", aggregateId: transfer.id, eventType: "transfer.received",
      dedupeKey: `transfer.received:${transfer.id}:grn`, warehouseId: transfer.toWarehouseId, correlationId: transfer.transferNumber,
      payload: { transferNumber: transfer.transferNumber, status: "RECEIVED", receivedAt: now.toISOString(), grnNumber: grn.grnNumber, units: units.toString() },
    });
    await auditAs(tx, actor, {
      action: "transfer.receiveGrn", entityType: "StockTransfer", entityId: id, warehouseId: transfer.toWarehouseId,
      before: { status: transfer.status }, after: { status: "RECEIVED", grnNumber: grn.grnNumber, units: units.toString() },
    });
    return { grnId: grn.id, grnNumber: grn.grnNumber };
  });
}

// ── shortages and claims ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The receiver closes a transfer that will not arrive in full: what was shipped but has not arrived is declared
 * missing and the transfer is done. Between warehouses of one unit the loss is written off at once (inventory
 * adjustment at cost). Between units it becomes a claim at the transfer price, which the sender decides
 * (decideTransferClaim): accepting it means the sender bears the loss, rejecting it means the receiver does.
 */
export async function closeTransferShort(actor: Actor, id: string, notes: string | null): Promise<{ claimId: string; claimNumber: string; status: "OPEN" | "ACCEPTED" }> {
  requireCan(actor, "inventory.transfer.manage");
  return getDb().$transaction(async (tx) => {
    const transfer = await lockTransfer(tx, id);
    requireWarehouse(actor, transfer.toWarehouseId);
    if (transfer.status !== "IN_TRANSIT" && transfer.status !== "PARTIALLY_RECEIVED") throw new DomainError("invalidState");
    const grn = await tx.goodsReceipt.findUnique({ where: { stockTransferId: id }, select: { id: true } });
    if (grn) throw new DomainError("invalidState");

    const interUnit = transfer.kind === "INTER_UNIT";
    const now = new Date();
    const missing: { lineId: string; sku: string; toSku: string | null; qty: Prisma.Decimal; value: Prisma.Decimal }[] = [];
    for (const line of transfer.lines) {
      const done = line.qtyReceived.add(line.qtyMissing);
      const qty = line.qtyShipped.sub(done);
      if (qty.lte(0)) continue;
      // Inter-unit: at the transfer price. Internal: at what the goods left with (the source's ledger row).
      const total = interUnit
        ? (line.lineValue ?? new Prisma.Decimal(0))
        : ((await tx.stockLedger.findFirst({
            where: { referenceType: "STOCK_TRANSFER", referenceId: transfer.id, movementType: "TRANSFER_OUT", skuId: line.skuId, batchId: line.batchId, binId: line.fromBinId },
            select: { valueChange: true },
          }))?.valueChange?.abs() ?? new Prisma.Decimal(0));
      missing.push({ lineId: line.id, sku: line.sku.code, toSku: line.toSku?.code ?? null, qty, value: shareOf(total, line.qtyShipped, done, line.qtyShipped) });
    }
    if (missing.length === 0) throw new DomainError("transferNothingMissing");

    for (const m of missing) await tx.stockTransferLine.update({ where: { id: m.lineId }, data: { qtyMissing: { increment: m.qty } } });
    await tx.stockTransfer.update({ where: { id }, data: { status: "RECEIVED", receivedAt: now } });

    const value = missing.reduce((s, m) => s.add(m.value), new Prisma.Decimal(0));
    const status = interUnit ? "OPEN" : "ACCEPTED";
    const claim = await tx.transferClaim.create({
      data: {
        claimNumber: await nextNumber(tx, "CLM", transfer.fromWarehouse.code, now),
        transferId: id, status, value, notes: notes?.trim() || null, raisedById: actor.id, raisedAt: now,
        ...(interUnit ? {} : { decidedById: actor.id, decidedAt: now }),
        lines: { create: missing.map((m) => ({ transferLineId: m.lineId, qty: m.qty, value: m.value })) },
      },
      select: { id: true, claimNumber: true },
    });

    // One unit: the goods are simply lost to it.
    if (!interUnit && value.gt(0)) {
      const gl = await getGlAccounts(tx);
      await createJournalEntry(tx, {
        type: "INVENTORY_ADJUSTMENT", warehouseId: transfer.fromWarehouseId, warehouseCode: transfer.fromWarehouse.code,
        referenceType: "TRANSFER_CLAIM", referenceId: claim.id, referenceNo: claim.claimNumber,
        description: `Lost in transit ${transfer.transferNumber} (${claim.claimNumber})`, at: now,
        lines: [
          { account: gl.adjustment, debit: value, description: `Lost in transit ${transfer.transferNumber}` },
          { account: gl.inventory, credit: value, description: `Never arrived ${transfer.transferNumber}` },
        ],
      });
    }

    await enqueueEvent(tx, {
      aggregateType: "StockTransfer", aggregateId: transfer.id, eventType: "transfer.received",
      dedupeKey: `transfer.received:${transfer.id}:short`, warehouseId: transfer.toWarehouseId, correlationId: transfer.transferNumber,
      payload: {
        transferNumber: transfer.transferNumber, status: "RECEIVED", receivedAt: now.toISOString(), claim: claim.claimNumber,
        missing: missing.map((m) => ({ sku: m.sku, qty: m.qty.toString() })),
      },
    });
    if (interUnit) {
      await claimEvent(tx, "claim.raised", claim.id, {
        transfer: {
          transferNumber: transfer.transferNumber, fromWarehouseId: transfer.fromWarehouseId, toWarehouseId: transfer.toWarehouseId,
          fromUnitId: transfer.fromBusinessUnitId, toUnitId: transfer.toBusinessUnitId, fromUnit: transfer.fromBusinessUnit.code, toUnit: transfer.toBusinessUnit.code, isReturn: !!transfer.returnOfId,
        },
        payload: {
          claimNumber: claim.claimNumber, status, value: value.toFixed(2), raisedAt: now.toISOString(),
          lines: missing.map((m) => ({ sku: m.sku, ...(m.toSku ? { toSku: m.toSku } : {}), qty: m.qty.toString(), value: m.value.toFixed(2) })),
        },
      });
    }
    await auditAs(tx, actor, {
      action: "transfer.closeShort", entityType: "StockTransfer", entityId: id, warehouseId: transfer.toWarehouseId,
      before: { status: transfer.status },
      after: { status: "RECEIVED", claim: claim.claimNumber, claimStatus: status, value: value.toFixed(2), missing: missing.map((m) => ({ sku: m.sku, qty: m.qty.toString() })) },
    });
    return { claimId: claim.id, claimNumber: claim.claimNumber, status };
  });
}

/** A claim event, once for each unit of the transfer: each unit's own systems hear of it. */
async function claimEvent(
  tx: Tx,
  eventType: "claim.raised" | "claim.decided",
  claimId: string,
  input: {
    transfer: {
      transferNumber: string; fromWarehouseId: string; toWarehouseId: string; fromUnitId: string; toUnitId: string; fromUnit: string; toUnit: string; isReturn: boolean;
    };
    payload: Record<string, unknown>;
  },
): Promise<void> {
  const t = input.transfer;
  for (const [warehouseId, side] of [[t.fromWarehouseId, "sender"], [t.toWarehouseId, "receiver"]] as const) {
    await enqueueEvent(tx, {
      aggregateType: "TransferClaim", aggregateId: claimId, eventType, dedupeKey: `${eventType}:${claimId}:${side}`, warehouseId,
      correlationId: t.transferNumber,
      payload: { ...input.payload, side, transferNumber: t.transferNumber, fromUnit: t.fromUnit, toUnit: t.toUnit, isReturn: t.isReturn },
    });
  }
}

/**
 * The sender of an inter-unit transfer decides a claim for goods that never arrived.
 *
 *   accept  the sender bears the loss: the original seller credits the buyer (Dr intercompany sales / Cr receivable),
 *           or, for a lost return, the returning buyer owes the price again and writes the goods off.
 *   reject  the receiver bears it: the buyer owes the goods and writes them off (Dr adjustment / Cr payable), or, for
 *           a lost return, the original seller credits the buyer anyway.
 */
export async function decideTransferClaim(actor: Actor, claimId: string, accept: boolean, notes: string | null): Promise<void> {
  requireCan(actor, "inventory.count.approve");
  await getDb().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM transfer_claims WHERE id = ${claimId}::uuid FOR UPDATE`;
    const claim = await tx.transferClaim.findUnique({
      where: { id: claimId },
      include: {
        transfer: {
          select: {
            id: true, transferNumber: true, kind: true, returnOfId: true, fromWarehouseId: true, toWarehouseId: true, fromBusinessUnitId: true, toBusinessUnitId: true,
            fromWarehouse: { select: { code: true } }, toWarehouse: { select: { code: true } },
            fromBusinessUnit: { select: { code: true } }, toBusinessUnit: { select: { code: true } },
          },
        },
      },
    });
    if (!claim) throw new DomainError("notFound");
    const t = claim.transfer;
    requireWarehouse(actor, t.fromWarehouseId);
    if (claim.status !== "OPEN" || t.kind !== "INTER_UNIT") throw new DomainError("invalidState");
    // Separation of duties: who raised the claim does not decide it (a super admin may, and the audit trail shows it).
    if (claim.raisedById === actor.id && actor.role !== "SUPER_ADMIN") throw new DomainError("claimOwnDecision");

    const now = new Date();
    const from = { warehouseId: t.fromWarehouseId, warehouseCode: t.fromWarehouse.code, unitId: t.fromBusinessUnitId, unit: t.fromBusinessUnit.code };
    const to = { warehouseId: t.toWarehouseId, warehouseCode: t.toWarehouse.code, unitId: t.toBusinessUnitId, unit: t.toBusinessUnit.code };
    const seller = t.returnOfId ? to : from;
    const buyer = t.returnOfId ? from : to;
    const bearer = accept ? from : to;

    if (claim.value.gt(0)) {
      const gl = await getGlAccounts(tx);
      const common = { type: "INTER_UNIT_CLAIM", referenceType: "TRANSFER_CLAIM", referenceId: claim.id, referenceNo: claim.claimNumber, at: now } as const;
      if (bearer === seller) {
        await createJournalEntry(tx, {
          ...common, warehouseId: seller.warehouseId, warehouseCode: seller.warehouseCode, counterpartyUnitId: buyer.unitId,
          description: `Claim ${claim.claimNumber} on ${t.transferNumber}: credited to ${buyer.unit}`,
          lines: [
            { account: gl.intercompanySales, debit: claim.value, description: `Goods lost on ${t.transferNumber}` },
            { account: gl.intercompanyReceivable, credit: claim.value, description: `Credited to ${buyer.unit}` },
          ],
        });
      } else {
        await createJournalEntry(tx, {
          ...common, warehouseId: buyer.warehouseId, warehouseCode: buyer.warehouseCode, counterpartyUnitId: seller.unitId,
          description: `Claim ${claim.claimNumber} on ${t.transferNumber}: loss borne by ${buyer.unit}`,
          lines: [
            { account: gl.adjustment, debit: claim.value, description: `Goods lost on ${t.transferNumber}` },
            { account: gl.intercompanyPayable, credit: claim.value, description: `Owed to ${seller.unit}` },
          ],
        });
      }
    }

    const status = accept ? "ACCEPTED" : "REJECTED";
    await tx.transferClaim.update({ where: { id: claim.id }, data: { status, decidedById: actor.id, decidedAt: now, decisionNotes: notes?.trim() || null } });
    await claimEvent(tx, "claim.decided", claim.id, {
      transfer: {
        transferNumber: t.transferNumber, fromWarehouseId: t.fromWarehouseId, toWarehouseId: t.toWarehouseId,
        fromUnitId: t.fromBusinessUnitId, toUnitId: t.toBusinessUnitId, fromUnit: from.unit, toUnit: to.unit, isReturn: !!t.returnOfId,
      },
      payload: { claimNumber: claim.claimNumber, status, value: claim.value.toFixed(2), decidedAt: now.toISOString(), lossBorneBy: bearer.unit },
    });
    await auditAs(tx, actor, {
      action: accept ? "transfer.claim.accept" : "transfer.claim.reject", entityType: "TransferClaim", entityId: claim.id, warehouseId: t.fromWarehouseId,
      before: { status: "OPEN" }, after: { status, claim: claim.claimNumber, transfer: t.transferNumber, value: claim.value.toFixed(2), bearer: bearer.unit },
    });
  });
}

// ── returns to the selling unit ────────────────────────────────────────────────────────────────────────────────

export interface ReturnableLine {
  lineId: string;
  /** The receiving unit's SKU and lot the goods came in as. */
  sku: { id: string; code: string; name: string };
  batchId: string;
  received: Prisma.Decimal;
  returned: Prisma.Decimal;
  returnable: Prisma.Decimal;
  unitPrice: Prisma.Decimal | null;
}

async function returnableLinesTx(tx: Tx, transferId: string): Promise<ReturnableLine[]> {
  const lines = await tx.stockTransferLine.findMany({
    where: { transferId, qtyReceived: { gt: 0 }, toSkuId: { not: null }, toBatchId: { not: null } },
    orderBy: { lineNo: "asc" },
    include: {
      toSku: { select: { id: true, code: true, name: true } },
      returnLines: { where: { transfer: { status: { not: "CANCELLED" } } }, select: { qtyRequested: true } },
    },
  });
  return lines.map((line) => {
    const returned = line.returnLines.reduce((s, r) => s.add(r.qtyRequested), new Prisma.Decimal(0));
    const returnable = Prisma.Decimal.max(line.qtyReceived.sub(returned), 0);
    return { lineId: line.id, sku: line.toSku!, batchId: line.toBatchId!, received: line.qtyReceived, returned, returnable, unitPrice: line.unitPrice };
  });
}

/** What of an inter-unit transfer the receiving unit can still send back, per line. */
export async function returnableLines(transferId: string): Promise<ReturnableLine[]> {
  return returnableLinesTx(getDb() as unknown as Tx, transferId);
}

export interface CreateReturnInput {
  notes: string | null;
  lines: { lineId: string; qty: number; stockStatus: "AVAILABLE" | "DAMAGED" | "QUARANTINE" }[];
}

/**
 * The receiving unit sends goods of an inter-unit transfer back to the unit that sold them: a new inter-unit transfer
 * the other way (returnOfId), of the very lots that came in, priced at the original transfer price. It waits for
 * approval in the returning unit, is shipped from there and received by the seller like any transfer.
 */
export async function createReturnTransfer(actor: Actor, originalId: string, input: CreateReturnInput): Promise<{ id: string; transferNumber: string }> {
  requireCan(actor, "inventory.transfer.manage");
  const wanted = input.lines.filter((l) => l.qty !== 0);
  if (wanted.length === 0) throw new DomainError("transferNeedsLines");
  if (wanted.some((l) => !isValidQuantity(l.qty))) throw new DomainError("invalidQuantity");
  if (new Set(wanted.map((l) => l.lineId)).size !== wanted.length) throw new DomainError("poDuplicateSku");
  if (wanted.some((l) => !["AVAILABLE", "DAMAGED", "QUARANTINE"].includes(l.stockStatus))) throw new DomainError("invalidState");

  return getDb().$transaction(async (tx) => {
    // Locking the original keeps two returns from both taking the same units.
    const original = await lockTransfer(tx, originalId);
    requireWarehouse(actor, original.toWarehouseId);
    if (original.kind !== "INTER_UNIT" || original.returnOfId || (original.status !== "RECEIVED" && original.status !== "PARTIALLY_RECEIVED")) {
      throw new DomainError("returnNotAllowed");
    }
    const returnable = new Map((await returnableLinesTx(tx, originalId)).map((l) => [l.lineId, l]));
    const byId = new Map(original.lines.map((l) => [l.id, l]));
    for (const want of wanted) {
      const line = returnable.get(want.lineId);
      const source = byId.get(want.lineId);
      if (!line || !source || !source.unitPrice) throw new DomainError("notFound");
      if (new Prisma.Decimal(want.qty).gt(line.returnable)) throw new DomainError("returnExceedsReceived", { sku: line.sku.code, max: line.returnable.toNumber() });
    }

    const now = new Date();
    const transfer = await tx.stockTransfer.create({
      data: {
        transferNumber: await nextNumber(tx, "TR", original.toWarehouse.code, now),
        fromWarehouseId: original.toWarehouseId, toWarehouseId: original.fromWarehouseId, kind: "INTER_UNIT", markupPercent: original.markupPercent,
        returnOfId: original.id, status: "REQUESTED", requestedAt: now, notes: input.notes?.trim() || null, createdById: actor.id,
        lines: {
          create: wanted.map((want, i) => {
            const source = byId.get(want.lineId)!;
            return {
              lineNo: i + 1, skuId: source.toSkuId!, batchId: source.toBatchId!, toSkuId: source.skuId, toBatchId: source.batchId,
              qtyRequested: new Prisma.Decimal(want.qty), unitPrice: source.unitPrice, stockStatus: want.stockStatus, returnOfLineId: source.id,
            };
          }),
        },
      },
      select: { id: true, transferNumber: true },
    });
    await auditAs(tx, actor, {
      action: "transfer.return.create", entityType: "StockTransfer", entityId: transfer.id, warehouseId: original.toWarehouseId,
      after: {
        transferNumber: transfer.transferNumber, returnOf: original.transferNumber, toUnit: original.fromBusinessUnit.code,
        lines: wanted.map((w) => ({ sku: returnable.get(w.lineId)!.sku.code, qty: w.qty, condition: w.stockStatus })),
      },
    });
    return transfer;
  });
}