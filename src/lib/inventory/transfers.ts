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
    if (transfer.kind !== "INTER_UNIT" || transfer.status !== "IN_TRANSIT" || transfer.lines.some((l) => l.qtyReceived.gt(0))) throw new DomainError("invalidState");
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
        referenceType: "STOCK_TRANSFER", referenceId: transfer.id, referenceNo: transfer.transferNumber,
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
