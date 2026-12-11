import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts, getInterUnitMarkup } from "../accounting";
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
      lines: { orderBy: { lineNo: "asc" }, include: { sku: true, toSku: true } },
      fromWarehouse: { select: { id: true, code: true } },
      toWarehouse: { select: { id: true, code: true } },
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

    // Inter-unit: every SKU needs its twin (same code) in the receiving unit.
    const targets = new Map<string, string>();
    if (interUnit) {
      const twins = await tx.sku.findMany({
        where: { businessUnitId: to.businessUnitId, code: { in: skus.map((s) => s.code) }, status: "ACTIVE" },
        select: { id: true, code: true, trackingType: true },
      });
      for (const sku of skus) {
        const twin = twins.find((t) => t.code === sku.code);
        if (!twin) throw new DomainError("interUnitSkuMissing", { sku: sku.code, unit: to.businessUnit.code });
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

        // Inter-unit: priced at what left plus the markup, and bound to the receiving SKU's lot.
        const cost = issued.value.toDecimalPlaces(2);
        const priced = interUnit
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

    // The sender's books: the goods leave at cost and are sold to the other unit at the transfer price.
    if (interUnit && (costTotal.gt(0) || saleTotal.gt(0))) {
      const gl = await getGlAccounts(tx);
      const to = transfer.toBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_SALE", warehouseId: transfer.fromWarehouseId, warehouseCode: transfer.fromWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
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
    let units = new Prisma.Decimal(0);
    let purchased = new Prisma.Decimal(0);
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
      await assertBinAccepts(tx, { bin, sku, qty: qty.toNumber(), stockStatus: "AVAILABLE" });

      // What the units are worth: the transfer price (inter-unit), else what they left with, read back from the
      // source warehouse's ledger row for this very line.
      const out = interUnit
        ? { unitCost: line.unitPrice, valueChange: line.lineValue }
        : await tx.stockLedger.findFirst({
            where: { referenceType: "STOCK_TRANSFER", referenceId: transfer.id, movementType: "TRANSFER_OUT", skuId: line.skuId, batchId: line.batchId, binId: line.fromBinId },
            select: { unitCost: true, valueChange: true },
          });
      const unitCost = out?.unitCost ?? sku.standardCost;
      // The exact value, shared out pro rata so the destination gains precisely what was shipped (a 4-decimal unit
      // cost alone would drift by cents on big quantities). The shares telescope: they always add up.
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
        warehouseId: transfer.toWarehouseId, skuId: sku.id, method: sku.costingMethod, batchId,
        qty, unitCost, receivedAt: now, lineValue,
      });
      purchased = purchased.add(lineValue ?? unitCost.mul(qty).toDecimalPlaces(2));
      await postMovement(tx, {
        warehouseId: transfer.toWarehouseId, binId: bin.id, skuId: sku.id, batchId, status: "AVAILABLE",
        qty, type: "TRANSFER_IN", referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
        performedById: actor.id, unitCost, valueChange: lineValue, occurredAt: now, correlationId: randomUUID(),
      });
      await tx.stockTransferLine.update({ where: { id: line.id }, data: { qtyReceived: { increment: qty }, toBinId: bin.id } });
      units = units.add(qty);
      arrived.push({ sku: line.sku.code, bin: bin.code, qty: qty.toString() });
    }

    // The receiver's books: the goods come in at the transfer price, owed to the sending unit.
    if (interUnit && purchased.gt(0)) {
      const gl = await getGlAccounts(tx);
      const from = transfer.fromBusinessUnit.code;
      await createJournalEntry(tx, {
        type: "INTER_UNIT_PURCHASE", warehouseId: transfer.toWarehouseId, warehouseCode: transfer.toWarehouse.code,
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
        description: `Inter-unit purchase ${transfer.transferNumber} from ${from}`, at: now,
        lines: [
          { account: gl.inventory, debit: purchased, description: `Stock in ${transfer.transferNumber}` },
          { account: gl.intercompanyPayable, credit: purchased, description: `Due to ${from}` },
        ],
      });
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
