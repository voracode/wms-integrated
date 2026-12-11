import { Prisma, type StockCountType, type StockStatus } from "@/generated/prisma/client";

import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { resolveBin, resolveSkuCode } from "../inbound/lookup";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { bookAdjustmentJournal, postAdjustment } from "./adjustments";
import { lockValuation } from "./valuation";

/**
 * Cycle counting / stock opname.
 *
 *   DRAFT → IN_PROGRESS → PENDING_APPROVAL → APPROVED            (REJECTED, CANCELLED)
 *                ↑______ recount requested ______|
 *
 * Operations never stop while counting. A line records the system quantity when the list was made (`snapshotQty`);
 * the VARIANCE, though, is judged at approval against what the system held at the moment that line was counted
 * (read back from the immutable ledger), so a pick made after the count is not mistaken for missing stock. The
 * adjustment is then applied to whatever is on the shelf now.
 *
 * Counters never see the system quantity of a blind count: callers only send it to approvers.
 */

/** Also what the entry screen can show: a count must never have lines its counters cannot reach. */
export const MAX_COUNT_LINES = 1000;
const MAX_LINES = MAX_COUNT_LINES;
/** Stock being received sits in the dock in flux; a count leaves those bins alone. */
const COUNTED_ZONE_TYPES = ["STORAGE", "PICKING", "QUARANTINE", "DAMAGED"] as const;

export interface CreateCountInput {
  warehouseId: string;
  type: StockCountType;
  zoneId: string | null;
  isBlind: boolean;
  scheduledFor: Date | null;
  notes: string | null;
  /** For SPOT counts: the bins to count (codes or barcodes). */
  binCodes: string[];
}

async function lockCount(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
  const count = await tx.stockCount.findUnique({ where: { id }, include: { warehouse: { select: { id: true, code: true } } } });
  if (!count) throw new DomainError("notFound");
  return count;
}

export async function createCount(actor: Actor, input: CreateCountInput): Promise<{ id: string; countNumber: string; lines: number }> {
  requireCan(actor, "inventory.count.manage");
  requireWarehouse(actor, input.warehouseId);

  return getDb().$transaction(async (tx) => {
    const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { id: true, code: true } });
    if (!warehouse) throw new DomainError("warehouseRequired");

    let zoneFilter: Prisma.StockBalanceWhereInput["bin"] = { zone: { type: { in: [...COUNTED_ZONE_TYPES] }, isActive: true } };
    if (input.zoneId) {
      const zone = await tx.zone.findFirst({ where: { id: input.zoneId, warehouseId: warehouse.id }, select: { id: true } });
      if (!zone) throw new DomainError("invalidZone");
      zoneFilter = { zoneId: zone.id, zone: { type: { in: [...COUNTED_ZONE_TYPES] } } };
    }
    if (input.type === "SPOT") {
      const bins = [];
      for (const code of input.binCodes) {
        const bin = await resolveBin(tx, warehouse.id, code);
        if (!bin || !(COUNTED_ZONE_TYPES as readonly string[]).includes(bin.zone.type)) throw new DomainError("binNotFound");
        bins.push(bin.id);
      }
      if (bins.length === 0) throw new DomainError("countNeedsBins");
      zoneFilter = { id: { in: bins } };
    }

    // Counts of one warehouse are created one at a time, so the overlap check below cannot race another creation.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"stock-count:" + warehouse.id}, 0))`;

    // One line per (bin, SKU, lot), whatever the stock status: the shelf is counted, not the status.
    // Serial-numbered goods are not counted here (their units are tracked one by one).
    const stock = await tx.stockBalance.groupBy({
      by: ["binId", "skuId", "batchId"],
      where: { warehouseId: warehouse.id, qtyOnHand: { gt: 0 }, bin: zoneFilter, sku: { trackingType: { not: "SERIAL" } } },
      _sum: { qtyOnHand: true },
      orderBy: [{ binId: "asc" }, { skuId: "asc" }, { batchId: "asc" }],
      take: MAX_LINES + 1,
    });
    if (stock.length === 0) throw new DomainError("countNothingToCount");
    if (stock.length > MAX_LINES) throw new DomainError("countTooLarge", { max: MAX_LINES });

    // Two open counts over the same bin would both write off the same missing units.
    const overlap = await tx.stockCountLine.findFirst({
      where: {
        binId: { in: [...new Set(stock.map((s) => s.binId))] },
        stockCount: { warehouseId: warehouse.id, status: { in: ["DRAFT", "IN_PROGRESS", "PENDING_APPROVAL"] } },
      },
      select: { stockCount: { select: { countNumber: true } } },
    });
    if (overlap) throw new DomainError("countOverlap", { number: overlap.stockCount.countNumber });

    const now = new Date();
    const count = await tx.stockCount.create({
      data: {
        countNumber: await nextNumber(tx, "SC", warehouse.code, now),
        warehouseId: warehouse.id,
        type: input.type,
        status: "IN_PROGRESS",
        zoneId: input.zoneId,
        isBlind: input.isBlind,
        scheduledFor: input.scheduledFor,
        snapshotAt: now,
        startedAt: now,
        notes: input.notes,
        createdById: actor.id,
      },
      select: { id: true, countNumber: true },
    });
    await tx.stockCountLine.createMany({
      data: stock.map((row) => ({
        stockCountId: count.id,
        binId: row.binId,
        skuId: row.skuId,
        batchId: row.batchId,
        snapshotQty: row._sum.qtyOnHand ?? new Prisma.Decimal(0),
      })),
    });
    await auditAs(tx, actor, {
      action: "count.create", entityType: "StockCount", entityId: count.id, warehouseId: warehouse.id,
      after: { countNumber: count.countNumber, type: input.type, blind: input.isBlind, lines: stock.length },
    });
    return { ...count, lines: stock.length };
  });
}

/** Record (or correct) the quantity counted for one line. */
export async function saveCountLine(actor: Actor, input: { countId: string; lineId: string; qty: number }): Promise<void> {
  requireCan(actor, "inventory.count.perform");
  if (!isValidQuantity(input.qty, true)) throw new DomainError("invalidQuantity");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, input.countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "IN_PROGRESS") throw new DomainError("countNotOpen");

    const line = await tx.stockCountLine.findFirst({ where: { id: input.lineId, stockCountId: count.id }, select: { id: true, countedQty: true, status: true } });
    if (!line) throw new DomainError("notFound");
    // Re-saving the same number must not move the moment it was counted: variances are judged as of that moment.
    if (line.status === "COUNTED" && line.countedQty?.equals(input.qty)) return;
    await tx.stockCountLine.update({
      where: { id: line.id },
      data: { countedQty: new Prisma.Decimal(input.qty), countedAt: new Date(), countedById: actor.id, status: "COUNTED" },
    });
  });
}

/** Stock found that the list did not expect (a SKU in a bin where the system has none). */
export async function addUnlistedCountLine(
  actor: Actor,
  input: { countId: string; binCode: string; skuCode: string; batchNo: string | null; qty: number },
): Promise<void> {
  requireCan(actor, "inventory.count.perform");
  if (!isValidQuantity(input.qty)) throw new DomainError("invalidQuantity");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, input.countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "IN_PROGRESS") throw new DomainError("countNotOpen");

    const bin = await resolveBin(tx, count.warehouseId, input.binCode);
    if (!bin || !(COUNTED_ZONE_TYPES as readonly string[]).includes(bin.zone.type)) throw new DomainError("binNotFound");
    const resolved = await resolveSkuCode(tx, count.warehouseId, input.skuCode);
    if (!resolved) throw new DomainError("unknownCode");
    const { sku } = resolved;
    if (sku.trackingType === "SERIAL") throw new DomainError("countSerialUnsupported", { sku: sku.code });

    // A lot that already exists, or the SKU's default lot for untracked goods; never a lot invented at the shelf.
    const batch = await tx.batch.findFirst({
      where: sku.trackingType === "BATCH" ? { skuId: sku.id, batchNo: input.batchNo ?? "", isDefault: false } : { skuId: sku.id, isDefault: true },
      select: { id: true },
    });
    if (!batch) throw new DomainError(sku.trackingType === "BATCH" ? "batchRequired" : "invalidState");

    const existing = await tx.stockCountLine.findUnique({
      where: { stockCountId_binId_skuId_batchId: { stockCountId: count.id, binId: bin.id, skuId: sku.id, batchId: batch.id } },
    });
    if (existing) {
      await tx.stockCountLine.update({
        where: { id: existing.id },
        data: { countedQty: new Prisma.Decimal(input.qty), countedAt: new Date(), countedById: actor.id, status: "COUNTED" },
      });
      return;
    }
    await tx.stockCountLine.create({
      data: {
        stockCountId: count.id, binId: bin.id, skuId: sku.id, batchId: batch.id,
        snapshotQty: new Prisma.Decimal(0), countedQty: new Prisma.Decimal(input.qty), countedAt: new Date(), countedById: actor.id, status: "COUNTED",
      },
    });
  });
}

/** Hand the count over for approval. Every line must have a counted quantity. */
export async function submitCount(actor: Actor, countId: string): Promise<void> {
  requireCan(actor, "inventory.count.perform");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "IN_PROGRESS") throw new DomainError("countNotOpen");

    const open = await tx.stockCountLine.count({ where: { stockCountId: count.id, status: { in: ["PENDING", "RECOUNT_REQUIRED"] } } });
    if (open > 0) throw new DomainError("countIncomplete", { max: open });

    const now = new Date();
    await tx.stockCount.update({ where: { id: count.id }, data: { status: "PENDING_APPROVAL", submittedAt: now } });
    const lines = await tx.stockCountLine.count({ where: { stockCountId: count.id } });
    // One labor record per count and counter: a resubmit after a recount extends it instead of counting the work twice.
    const startedAt = count.startedAt ?? count.createdAt;
    const durationSeconds = Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000));
    const previous = await tx.laborLog.findFirst({ where: { userId: actor.id, activity: "COUNTING", referenceType: "STOCK_COUNT", referenceId: count.id }, select: { id: true } });
    if (previous) await tx.laborLog.update({ where: { id: previous.id }, data: { endedAt: now, durationSeconds, units: lines } });
    else {
      await tx.laborLog.create({
        data: { userId: actor.id, warehouseId: count.warehouseId, activity: "COUNTING", referenceType: "STOCK_COUNT", referenceId: count.id, startedAt, endedAt: now, durationSeconds, units: lines },
      });
    }
    await auditAs(tx, actor, { action: "count.submit", entityType: "StockCount", entityId: count.id, warehouseId: count.warehouseId, after: { lines } });
  });
}

/** Approver sends specific lines back to be counted again; the count reopens. */
export async function requestRecount(actor: Actor, countId: string, lineIds: string[]): Promise<void> {
  requireCan(actor, "inventory.count.approve");
  if (lineIds.length === 0) throw new DomainError("countNoLinesSelected");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "PENDING_APPROVAL") throw new DomainError("invalidState");

    const changed = await tx.stockCountLine.updateMany({
      where: { id: { in: lineIds }, stockCountId: count.id },
      data: { status: "RECOUNT_REQUIRED", recountCount: { increment: 1 } },
    });
    if (changed.count !== lineIds.length) throw new DomainError("notFound");
    await tx.stockCount.update({ where: { id: count.id }, data: { status: "IN_PROGRESS", submittedAt: null } });
    await auditAs(tx, actor, { action: "count.recount", entityType: "StockCount", entityId: count.id, warehouseId: count.warehouseId, after: { lines: changed.count } });
  });
}

export async function rejectCount(actor: Actor, countId: string, reason: string): Promise<void> {
  requireCan(actor, "inventory.count.approve");
  const why = reason.trim();
  if (!why || why.length > 500) throw new DomainError("countReasonRequired");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "PENDING_APPROVAL") throw new DomainError("invalidState");
    await tx.stockCount.update({ where: { id: count.id }, data: { status: "REJECTED", rejectionReason: why } });
    await auditAs(tx, actor, { action: "count.reject", entityType: "StockCount", entityId: count.id, warehouseId: count.warehouseId, after: { reason: why } });
  });
}

export async function cancelCount(actor: Actor, countId: string): Promise<void> {
  requireCan(actor, "inventory.count.manage");

  await getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "DRAFT" && count.status !== "IN_PROGRESS") throw new DomainError("invalidState");
    await tx.stockCount.update({ where: { id: count.id }, data: { status: "CANCELLED" } });
    await auditAs(tx, actor, { action: "count.cancel", entityType: "StockCount", entityId: count.id, warehouseId: count.warehouseId, before: { status: count.status } });
  });
}

/**
 * What the system held for (bin, SKU, lot), all statuses together, at a moment in the past: the latest running
 * balance of each status key at or before that moment, read from the append-only ledger.
 */
export async function systemQuantityAt(tx: Tx, key: { binId: string; skuId: string; batchId: string }, at: Date): Promise<Prisma.Decimal> {
  const result = await systemQuantitiesAt(tx, [{ id: "single", ...key, at }], null);
  return result.get("single") ?? new Prisma.Decimal(0);
}

/**
 * The same, for many lines in ONE query. `countId` names the count being judged: stock adjustments made AFTER a line
 * was counted (a manual write-off, another count's approval) already corrected the books for the shortfall the
 * counter saw, so they are added back — otherwise the same missing units would be written off twice. The count's own
 * postings are excluded.
 *
 * Instants travel as UTC text and are compared as `timestamp` (the column type), so the database session time zone
 * can never shift the cutoff.
 */
export async function systemQuantitiesAt(
  tx: Tx,
  lines: { id: string; binId: string; skuId: string; batchId: string; at: Date }[],
  countId: string | null,
): Promise<Map<string, Prisma.Decimal>> {
  const result = new Map<string, Prisma.Decimal>();
  if (lines.length === 0) return result;
  const rows = await tx.$queryRaw<{ id: string; qty: Prisma.Decimal | null }[]>`
    WITH k AS (
      SELECT * FROM unnest(${lines.map((l) => l.id)}::text[], ${lines.map((l) => l.binId)}::uuid[], ${lines.map((l) => l.skuId)}::uuid[],
                           ${lines.map((l) => l.batchId)}::uuid[], ${lines.map((l) => l.at.toISOString())}::timestamp[])
        AS t(id, bin_id, sku_id, batch_id, at)
    )
    SELECT k.id,
      COALESCE((
        SELECT SUM(latest.q) FROM (
          SELECT DISTINCT ON (sl."stockStatus") sl."qtyAfter" AS q
            FROM stock_ledger sl
           WHERE sl."binId" = k.bin_id AND sl."skuId" = k.sku_id AND sl."batchId" = k.batch_id AND sl."occurredAt" <= k.at
           ORDER BY sl."stockStatus", sl.seq DESC
        ) latest
      ), 0)
      + COALESCE((
        SELECT SUM(a."qtyChange") FROM stock_ledger a
         WHERE a."binId" = k.bin_id AND a."skuId" = k.sku_id AND a."batchId" = k.batch_id AND a."occurredAt" > k.at
           AND a."movementType" IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'WRITE_OFF')
           AND a."referenceId" IS DISTINCT FROM ${countId}::uuid
      ), 0) AS qty
    FROM k`;
  for (const row of rows) result.set(row.id, new Prisma.Decimal(row.qty ?? 0));
  return result;
}

/** Status a counting gain takes, from the kind of bin it was found in. */
function gainStatus(zoneType: string): StockStatus {
  if (zoneType === "QUARANTINE") return "QUARANTINE";
  if (zoneType === "DAMAGED") return "DAMAGED";
  return "AVAILABLE";
}

/**
 * Approve: recompute each variance (see the header comment), post one adjustment per differing line, book one
 * journal and tell the ERP. All or nothing.
 */
export async function approveCount(actor: Actor, countId: string): Promise<{ countNumber: string; adjusted: number; netValue: string }> {
  requireCan(actor, "inventory.count.approve");

  return getDb().$transaction(async (tx) => {
    const count = await lockCount(tx, countId);
    requireWarehouse(actor, count.warehouseId);
    if (count.status !== "PENDING_APPROVAL") throw new DomainError("invalidState");

    const lines = await tx.stockCountLine.findMany({
      where: { stockCountId: count.id },
      include: { sku: true, bin: { include: { zone: true } } },
    });
    if (lines.some((l) => l.countedQty === null || l.countedAt === null)) throw new DomainError("countIncomplete", { max: lines.filter((l) => l.countedQty === null).length });

    const now = new Date();
    const values: Prisma.Decimal[] = [];
    const changes: { sku: string; bin: string; variance: string; value: string }[] = [];

    // Fixed order so two approvals touching the same SKUs cannot lock balances and valuations in opposite orders.
    const ordered = [...lines].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.binId.localeCompare(b.binId) || a.batchId.localeCompare(b.batchId));
    const systemAt = await systemQuantitiesAt(tx, ordered.map((l) => ({ id: l.id, binId: l.binId, skuId: l.skuId, batchId: l.batchId, at: l.countedAt as Date })), count.id);
    for (const line of ordered) {
      const counted = line.countedQty as Prisma.Decimal;
      const system = systemAt.get(line.id) ?? new Prisma.Decimal(0);
      const variance = counted.sub(system);
      let varianceValue = new Prisma.Decimal(0);

      if (!variance.isZero()) {
        const common = {
          warehouseId: count.warehouseId, binId: line.binId, skuId: line.skuId, batchId: line.batchId, reason: "COUNT_VARIANCE" as const,
          referenceType: "STOCK_COUNT" as const, referenceId: count.id, referenceNo: count.countNumber, performedById: actor.id,
          sku: { costingMethod: line.sku.costingMethod, standardCost: line.sku.standardCost }, occurredAt: now,
        };
        if (variance.isPositive()) {
          varianceValue = (await postAdjustment(tx, { ...common, status: gainStatus(line.bin.zone.type), delta: variance.toNumber() })).value;
        } else {
          varianceValue = await removeMissingStock(tx, line, variance.abs(), common);
        }
        values.push(varianceValue);
        changes.push({ sku: line.sku.code, bin: line.bin.code, variance: variance.toString(), value: varianceValue.toString() });
      }

      await tx.stockCountLine.update({
        where: { id: line.id },
        // `systemQtyAtApproval` holds the system quantity AT THE MOMENT OF THE COUNT (see the header comment).
        data: { status: "VERIFIED", systemQtyAtApproval: system, varianceQty: variance, varianceValue },
      });
    }

    const journal = await bookAdjustmentJournal(tx, {
      warehouseId: count.warehouseId, warehouseCode: count.warehouse.code, referenceType: "STOCK_COUNT", referenceId: count.id,
      referenceNo: count.countNumber, description: `Counting variance ${count.countNumber}`, values, at: now,
    });

    await tx.stockCount.update({ where: { id: count.id }, data: { status: "APPROVED", approvedAt: now, approvedById: actor.id } });
    const net = values.reduce((s, v) => s.add(v), new Prisma.Decimal(0));
    if (changes.length > 0) {
      await enqueueEvent(tx, {
        aggregateType: "StockCount",
        aggregateId: count.id,
        eventType: "inventory.count_approved",
        dedupeKey: `inventory.count_approved:${count.id}`,
        warehouseId: count.warehouseId,
        correlationId: count.countNumber,
        payload: { countNumber: count.countNumber, warehouse: count.warehouse.code, journal: journal?.entryNumber ?? null, netValue: net.toFixed(2), lines: changes },
      });
    }
    await auditAs(tx, actor, {
      action: "count.approve", entityType: "StockCount", entityId: count.id, warehouseId: count.warehouseId,
      before: { status: "PENDING_APPROVAL" }, after: { status: "APPROVED", adjusted: changes.length, netValue: net.toFixed(2), journal: journal?.entryNumber ?? null },
    });
    return { countNumber: count.countNumber, adjusted: changes.length, netValue: net.toFixed(2) };
  });
}

/**
 * Take `missing` units out of a (bin, SKU, lot) whose shelf turned out emptier than the books. Held (suspect) stock
 * goes first, then sellable, quarantined, damaged and last-minute QC stock; units already allocated to orders cannot be
 * written off from under them.
 */
async function removeMissingStock(
  tx: Tx,
  line: { binId: string; skuId: string; batchId: string },
  missing: Prisma.Decimal,
  common: Omit<Parameters<typeof postAdjustment>[1], "status" | "delta">,
): Promise<Prisma.Decimal> {
  // Held stock first: units parked as "suspect" (a short pick) are the ones a count is meant to settle.
  const order: StockStatus[] = ["ON_HOLD", "AVAILABLE", "QUARANTINE", "DAMAGED", "PENDING_QC"];
  // Valuation before balances: the system-wide lock order (see lockValuation).
  const warehouse = await tx.bin.findUniqueOrThrow({ where: { id: line.binId }, select: { warehouseId: true } });
  await lockValuation(tx, warehouse.warehouseId, line.skuId);
  const balances = await tx.stockBalance.findMany({ where: { binId: line.binId, skuId: line.skuId, batchId: line.batchId }, orderBy: { id: "asc" } });
  for (const balance of balances) await tx.$queryRaw`SELECT 1 FROM stock_balances WHERE id = ${balance.id}::uuid FOR UPDATE`;
  const fresh = await tx.stockBalance.findMany({ where: { id: { in: balances.map((b) => b.id) } } });

  let left = missing;
  let total = new Prisma.Decimal(0);
  for (const status of order) {
    if (left.lte(0)) break;
    const balance = fresh.find((b) => b.status === status);
    if (!balance) continue;
    const free = balance.qtyOnHand.sub(balance.qtyAllocated);
    const take = Prisma.Decimal.min(left, free);
    if (take.lte(0)) continue;
    total = total.add((await postAdjustment(tx, { ...common, status, delta: take.neg().toNumber() })).value);
    left = left.sub(take);
  }
  if (left.gt(0)) {
    const sku = await tx.sku.findUnique({ where: { id: line.skuId }, select: { code: true } });
    throw new DomainError("countVarianceAllocated", { sku: sku?.code ?? "", max: missing.sub(left).toNumber() });
  }
  return total;
}
