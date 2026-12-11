import type { AllocationStrategy } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import { todayInDili } from "../datetime";
import type { Tx } from "../db";
import { DomainError } from "../domain";
import { isValidQuantity } from "../quantity";

/**
 * FIFO / FEFO stock allocation.
 *
 *  • FEFO (first-expired, first-out) for goods with a shelf life: the lot that expires soonest goes first, so nothing
 *    is left to expire on the shelf. Lots without an expiry date come after dated ones.
 *  • FIFO (first-in, first-out): the oldest received lot goes first.
 *
 * Only stock that can really be sold is eligible: AVAILABLE status, in an active storage or picking bin, in a lot
 * that is not blocked or expired and (when the customer or SKU demands it) still has enough shelf life left.
 *
 * The planner is a pure function; `allocateStock` wraps it with the row locks and the writes.
 */

export interface AllocationCandidate {
  balanceId: string;
  binId: string;
  /** Display only (screens that preview the pick order). */
  binCode?: string;
  batchId: string;
  batchNo?: string;
  /** On hand minus already allocated. */
  available: number;
  expiryDate: Date | null;
  /** When the lot was received (FIFO order, and the tie-breaker for FEFO). */
  receivedAt: Date;
  binPickSequence: number;
  binIsPickFace: boolean;
}

export interface AllocationPlanLine {
  balanceId: string;
  binId: string;
  batchId: string;
  qty: number;
}

export interface AllocationPlan {
  lines: AllocationPlanLine[];
  allocated: number;
  shortfall: number;
}

export interface PlanOptions {
  strategy: AllocationStrategy;
  /** Today's date in Dili (date-only value): lots that expired before it are never allocated. */
  today: Date;
  /** Refuse lots with fewer days of shelf life left than this (dated lots only). */
  minShelfLifeDays?: number | null;
}

const MS_PER_DAY = 86_400_000;
const toMilli = (value: number): number => Math.round(value * 1000);

function daysLeft(expiry: Date, today: Date): number {
  return Math.round((expiry.getTime() - today.getTime()) / MS_PER_DAY);
}

/** Eligible candidates in the order they should be consumed. */
export function rankCandidates(candidates: readonly AllocationCandidate[], options: PlanOptions): AllocationCandidate[] {
  const eligible = candidates.filter((c) => {
    if (toMilli(c.available) <= 0) return false;
    if (c.expiryDate) {
      const left = daysLeft(c.expiryDate, options.today);
      if (left < 0) return false; // expired yesterday or earlier
      if (options.minShelfLifeDays != null && left < options.minShelfLifeDays) return false;
    }
    return true;
  });

  const byExpiry = (a: AllocationCandidate, b: AllocationCandidate) => {
    if (a.expiryDate && b.expiryDate) return a.expiryDate.getTime() - b.expiryDate.getTime();
    if (a.expiryDate) return -1; // dated lots before undated ones
    if (b.expiryDate) return 1;
    return 0;
  };
  const byReceipt = (a: AllocationCandidate, b: AllocationCandidate) => a.receivedAt.getTime() - b.receivedAt.getTime();
  // Within the same lot, empty the pick face first, then follow the walking route.
  const byLocation = (a: AllocationCandidate, b: AllocationCandidate) =>
    Number(b.binIsPickFace) - Number(a.binIsPickFace) || a.binPickSequence - b.binPickSequence;

  // The balance id is the last word, so the same stock always yields the same plan whatever order it was loaded in.
  const byId = (a: AllocationCandidate, b: AllocationCandidate) => (a.balanceId < b.balanceId ? -1 : a.balanceId > b.balanceId ? 1 : 0);
  return [...eligible].sort((a, b) =>
    options.strategy === "FEFO"
      ? byExpiry(a, b) || byReceipt(a, b) || byLocation(a, b) || byId(a, b)
      : byReceipt(a, b) || byExpiry(a, b) || byLocation(a, b) || byId(a, b),
  );
}

/**
 * Decide which balances supply `qty`. Works in thousandths so decimal quantities never drift, and a request for whole
 * units is only ever served in whole units.
 */
export function planAllocation(candidates: readonly AllocationCandidate[], qty: number, options: PlanOptions): AllocationPlan {
  const wanted = toMilli(qty);
  const wholeUnits = wanted % 1000 === 0;
  let remaining = wanted;
  const lines: AllocationPlanLine[] = [];

  for (const candidate of rankCandidates(candidates, options)) {
    if (remaining <= 0) break;
    let take = Math.min(remaining, toMilli(candidate.available));
    if (wholeUnits) take -= take % 1000;
    if (take <= 0) continue;
    lines.push({ balanceId: candidate.balanceId, binId: candidate.binId, batchId: candidate.batchId, qty: take / 1000 });
    remaining -= take;
  }
  return { lines, allocated: (wanted - remaining) / 1000, shortfall: remaining / 1000 };
}

// ── database side ────────────────────────────────────────────────────────────

/**
 * Lock and load every balance of a SKU that could be sold from this warehouse. The locks are taken in id order, so two
 * allocations or a transfer shipment touching the same SKU queue instead of deadlocking, and none of them can
 * hand the same unit out twice.
 */
export async function loadAllocatableBalances(
  tx: Pick<Tx, "$queryRaw" | "stockBalance">,
  warehouseId: string,
  skuId: string,
  options: { lock?: boolean } = {},
): Promise<AllocationCandidate[]> {
  // `lock: false` is for screens that only PREVIEW the pick order; anything that reserves or moves stock must lock.
  const found =
    options.lock === false
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT b.id
            FROM stock_balances b
            JOIN bins bn ON bn.id = b."binId" AND bn.status = 'ACTIVE'
            JOIN zones z ON z.id = bn."zoneId" AND z."isActive" AND z.type IN ('STORAGE', 'PICKING')
            JOIN batches ba ON ba.id = b."batchId" AND ba.status = 'AVAILABLE'
           WHERE b."warehouseId" = ${warehouseId}::uuid AND b."skuId" = ${skuId}::uuid
             AND b.status = 'AVAILABLE' AND b."qtyOnHand" > b."qtyAllocated"
           ORDER BY b.id`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT b.id
            FROM stock_balances b
            JOIN bins bn ON bn.id = b."binId" AND bn.status = 'ACTIVE'
            JOIN zones z ON z.id = bn."zoneId" AND z."isActive" AND z.type IN ('STORAGE', 'PICKING')
            JOIN batches ba ON ba.id = b."batchId" AND ba.status = 'AVAILABLE'
           WHERE b."warehouseId" = ${warehouseId}::uuid AND b."skuId" = ${skuId}::uuid
             AND b.status = 'AVAILABLE' AND b."qtyOnHand" > b."qtyAllocated"
           ORDER BY b.id
             FOR UPDATE OF b`;
  if (found.length === 0) return [];

  const rows = await tx.stockBalance.findMany({
    where: { id: { in: found.map((l) => l.id) } },
    include: { bin: { select: { code: true, pickSequence: true, isPickFace: true } }, batch: { select: { batchNo: true, expiryDate: true, receivedAt: true } } },
  });
  return rows.map((row) => ({
    balanceId: row.id,
    binId: row.binId,
    binCode: row.bin.code,
    batchId: row.batchId,
    batchNo: row.batch.batchNo,
    available: row.qtyOnHand.sub(row.qtyAllocated).toNumber(),
    expiryDate: row.batch.expiryDate,
    receivedAt: row.batch.receivedAt,
    binPickSequence: row.bin.pickSequence,
    binIsPickFace: row.bin.isPickFace,
  }));
}

export interface AllocateInput {
  warehouseId: string;
  skuId: string;
  qty: number;
  salesOrderLineId: string;
  /** Defaults to the SKU's own strategy. */
  strategy?: AllocationStrategy;
  minShelfLifeDays?: number | null;
}

export interface AllocateResult extends AllocationPlan {
  strategy: AllocationStrategy;
}

/**
 * Reserve stock for a sales-order line. Partial allocation is normal (the rest is a backorder): the caller reads
 * `shortfall`. Must run inside the caller's transaction; the caller has already authorised the order.
 */
export async function allocateStock(tx: Tx, input: AllocateInput): Promise<AllocateResult> {
  if (!isValidQuantity(input.qty)) throw new DomainError("invalidQuantity");

  // The order line is locked first: allocations and releases for one line are serialised, and the line is checked
  // to be what the caller says it is and to still need stock.
  await tx.$queryRaw`SELECT 1 FROM sales_order_lines WHERE id = ${input.salesOrderLineId}::uuid FOR UPDATE`;
  const line = await tx.salesOrderLine.findUnique({
    where: { id: input.salesOrderLineId },
    select: { skuId: true, qtyOrdered: true, qtyCancelled: true, qtyAllocated: true, salesOrder: { select: { warehouseId: true, status: true } } },
  });
  if (!line || line.skuId !== input.skuId || line.salesOrder.warehouseId !== input.warehouseId) throw new DomainError("notFound");
  if (["CANCELLED", "SHIPPED", "DELIVERED", "RETURNED"].includes(line.salesOrder.status)) throw new DomainError("invalidState");
  // `qtyAllocated` counts everything reserved for the line so far, picked units included (picking only consumes the
  // reservation on the shelf), so what still needs stock is what was ordered minus cancelled minus allocated.
  const open = line.qtyOrdered.sub(line.qtyCancelled).sub(line.qtyAllocated);
  if (open.lt(input.qty)) throw new DomainError("allocationExceedsOrder", { max: Math.max(0, open.toNumber()) });

  const sku = await tx.sku.findUnique({ where: { id: input.skuId }, select: { allocationStrategy: true, minRemainingShelfLifeDays: true, trackingType: true } });
  if (!sku) throw new DomainError("notFound");
  const serial = sku.trackingType === "SERIAL";
  // Serial-numbered goods are reserved unit by unit.
  if (serial && !Number.isInteger(input.qty)) throw new DomainError("serialQuantityWhole");
  const strategy = input.strategy ?? sku.allocationStrategy;

  const candidates = await loadAllocatableBalances(tx, input.warehouseId, input.skuId);
  const plan = planAllocation(candidates, input.qty, {
    strategy,
    today: todayInDili(),
    minShelfLifeDays: input.minShelfLifeDays ?? sku.minRemainingShelfLifeDays,
  });

  for (const part of plan.lines) {
    // The CHECK (qtyAllocated <= qtyOnHand) is the backstop; the lock above is what makes it hold.
    await tx.stockBalance.update({
      where: { id: part.balanceId },
      data: { qtyAllocated: { increment: new Prisma.Decimal(part.qty) }, version: { increment: 1 } },
    });
    await tx.stockAllocation.create({
      data: {
        warehouseId: input.warehouseId,
        salesOrderLineId: input.salesOrderLineId,
        skuId: input.skuId,
        batchId: part.batchId,
        binId: part.binId,
        qty: new Prisma.Decimal(part.qty),
        strategy,
      },
    });
    if (serial) {
      // The units on that shelf that are still free, lowest serial number first, are put aside for this line.
      const units = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM serial_numbers
         WHERE "skuId" = ${input.skuId}::uuid AND "binId" = ${part.binId}::uuid AND "batchId" = ${part.batchId}::uuid AND status = 'IN_STOCK'
         ORDER BY "serialNo" LIMIT ${part.qty}::int FOR UPDATE`;
      if (units.length !== part.qty) throw new DomainError("invalidState");
      await tx.serialNumber.updateMany({ where: { id: { in: units.map((u) => u.id) } }, data: { status: "ALLOCATED", salesOrderLineId: input.salesOrderLineId } });
    }
  }
  if (plan.allocated > 0) {
    await tx.salesOrderLine.update({ where: { id: input.salesOrderLineId }, data: { qtyAllocated: { increment: new Prisma.Decimal(plan.allocated) } } });
  }
  return { ...plan, strategy };
}

/**
 * Give reserved stock back (order cancelled, line reduced). Releases the newest reservations first, up to `qty`
 * (everything when omitted); returns how much was released.
 */
export async function releaseAllocations(tx: Tx, input: { salesOrderLineId: string; qty?: number }): Promise<number> {
  // Same line lock as allocateStock, taken BEFORE the reservations are read: two releases of one line queue up
  // instead of both giving back the same units.
  await tx.$queryRaw`SELECT 1 FROM sales_order_lines WHERE id = ${input.salesOrderLineId}::uuid FOR UPDATE`;
  const active = await tx.stockAllocation.findMany({
    where: { salesOrderLineId: input.salesOrderLineId, status: "ACTIVE" },
    orderBy: { allocatedAt: "desc" },
  });
  if (active.length === 0) return 0;
  // Lock the balances first, always in id order.
  const balances = await tx.stockBalance.findMany({
    where: { OR: active.map((a) => ({ binId: a.binId, skuId: a.skuId, batchId: a.batchId, status: "AVAILABLE" as const })) },
    orderBy: { id: "asc" },
    select: { id: true, binId: true, skuId: true, batchId: true },
  });
  for (const balance of balances) await tx.$queryRaw`SELECT 1 FROM stock_balances WHERE id = ${balance.id}::uuid FOR UPDATE`;

  let left = input.qty === undefined ? Number.POSITIVE_INFINITY : toMilli(input.qty);
  let released = 0;
  for (const allocation of active) {
    if (left <= 0) break;
    const amount = Math.min(left, toMilli(allocation.qty.toNumber()));
    const whole = amount === toMilli(allocation.qty.toNumber());
    const balance = balances.find((b) => b.binId === allocation.binId && b.skuId === allocation.skuId && b.batchId === allocation.batchId);
    // A reservation without its balance would mean the books are inconsistent; never "release" it silently.
    if (!balance) throw new DomainError("invalidState");
    await tx.stockBalance.update({ where: { id: balance.id }, data: { qtyAllocated: { decrement: new Prisma.Decimal(amount / 1000) }, version: { increment: 1 } } });
    // Serial units put aside for this line on that shelf become free again.
    const freed = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM serial_numbers
       WHERE "salesOrderLineId" = ${input.salesOrderLineId}::uuid AND "binId" = ${allocation.binId}::uuid AND "batchId" = ${allocation.batchId}::uuid AND status = 'ALLOCATED'
       ORDER BY "serialNo" DESC LIMIT ${Math.round(amount / 1000)}::int FOR UPDATE`;
    if (freed.length > 0) await tx.serialNumber.updateMany({ where: { id: { in: freed.map((u) => u.id) } }, data: { status: "IN_STOCK", salesOrderLineId: null } });
    if (whole) {
      await tx.stockAllocation.update({ where: { id: allocation.id }, data: { status: "RELEASED", releasedAt: new Date() } });
    } else {
      await tx.stockAllocation.update({ where: { id: allocation.id }, data: { qty: { decrement: new Prisma.Decimal(amount / 1000) } } });
    }
    left -= amount;
    released += amount;
  }
  if (released > 0) {
    await tx.salesOrderLine.update({ where: { id: input.salesOrderLineId }, data: { qtyAllocated: { decrement: new Prisma.Decimal(released / 1000) } } });
  }
  return released / 1000;
}
