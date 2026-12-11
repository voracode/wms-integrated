import { Prisma } from "@/generated/prisma/client";

import { diliLocalToUtc, parseDateOnly, toDiliDateKey } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireBusinessUnit, requireCan, type Actor } from "../domain";
import { enqueueEvent } from "../outbox";

/**
 * Month-end close per business unit.
 *
 * Closing a month freezes that unit's books through its last day: the database refuses any journal entry of the unit
 * dated on or before it (journal_entries_unit_period_lock), and the stock value at the end of the month is kept as
 * the closing figure. Only a month that has ended can be closed; the latest close can be undone (reopened).
 */

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Last day of a month "YYYY-MM", as a date key. */
export function monthEndKey(month: string): string {
  const match = MONTH.exec(month);
  if (!match) throw new DomainError("periodInvalid");
  const year = Number(match[1]);
  const index = Number(match[2]);
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

/** Value of the unit's stock at the end of a day (Dili): the sum of every valued movement of its warehouses until then. */
export async function stockValueAt(db: Pick<Tx, "$queryRaw">, businessUnitId: string, dateKey: string): Promise<Prisma.Decimal> {
  // Midnight in Dili at the start of the next day (Date.UTC-style day overflow rolls into the next month).
  const before = diliLocalToUtc({ year: Number(dateKey.slice(0, 4)), month: Number(dateKey.slice(5, 7)), day: Number(dateKey.slice(8, 10)) + 1 });
  const rows = await db.$queryRaw<{ value: Prisma.Decimal | null }[]>`
    SELECT sum(l."valueChange") AS value
      FROM "stock_ledger" l JOIN "warehouses" w ON w."id" = l."warehouseId"
     WHERE w."businessUnitId" = ${businessUnitId}::uuid AND l."occurredAt" < ${before}`;
  return new Prisma.Decimal(rows[0]?.value ?? 0).toDecimalPlaces(2);
}

export async function closePeriod(actor: Actor, input: { businessUnitId: string; month: string; notes?: string | null }): Promise<{ periodEnd: string; stockValue: string }> {
  requireCan(actor, "finance.manage");
  requireBusinessUnit(actor, input.businessUnitId);
  const endKey = monthEndKey(input.month);
  // Only a month that is over: closing the running month would stop today's work.
  if (endKey >= toDiliDateKey(new Date())) throw new DomainError("periodNotEnded");

  return getDb().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${input.businessUnitId}`}))`;
    const unit = await tx.businessUnit.findUnique({ where: { id: input.businessUnitId }, select: { id: true, code: true } });
    if (!unit) throw new DomainError("notFound");
    const latest = await tx.accountingPeriodClose.findFirst({ where: { businessUnitId: unit.id }, orderBy: { periodEnd: "desc" }, select: { periodEnd: true } });
    if (latest && toDiliKeyOfDate(latest.periodEnd) >= endKey) throw new DomainError("periodAlreadyClosed", { date: toDiliKeyOfDate(latest.periodEnd) });

    const stockValue = await stockValueAt(tx, unit.id, endKey);
    const close = await tx.accountingPeriodClose.create({
      data: { businessUnitId: unit.id, periodEnd: parseDateOnly(endKey), stockValue, notes: input.notes?.trim() || null, closedById: actor.id },
      select: { id: true },
    });
    await enqueueEvent(tx, {
      aggregateType: "AccountingPeriodClose", aggregateId: close.id, eventType: "period.closed", dedupeKey: `period.closed:${close.id}`,
      businessUnitId: unit.id, correlationId: `${unit.code}:${endKey}`,
      payload: { businessUnit: unit.code, closedThrough: endKey, stockValue: stockValue.toFixed(2) },
    });
    await auditAs(tx, actor, { action: "period.close", entityType: "BusinessUnit", entityId: unit.id, after: { unit: unit.code, periodEnd: endKey, stockValue: stockValue.toFixed(2) } });
    return { periodEnd: endKey, stockValue: stockValue.toFixed(2) };
  });
}

/** Undo the latest close of a unit, so its last closed month takes entries again. */
export async function reopenLatestPeriod(actor: Actor, businessUnitId: string, reason: string): Promise<{ periodEnd: string }> {
  requireCan(actor, "finance.manage");
  requireBusinessUnit(actor, businessUnitId);
  if (!reason.trim()) throw new DomainError("reasonRequired");
  return getDb().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${businessUnitId}`}))`;
    const latest = await tx.accountingPeriodClose.findFirst({ where: { businessUnitId }, orderBy: { periodEnd: "desc" }, include: { businessUnit: { select: { code: true } } } });
    if (!latest) throw new DomainError("invalidState");
    await tx.accountingPeriodClose.delete({ where: { id: latest.id } });
    const periodEnd = toDiliKeyOfDate(latest.periodEnd);
    // What stays closed now: the close before this one, if any.
    const previous = await tx.accountingPeriodClose.findFirst({ where: { businessUnitId }, orderBy: { periodEnd: "desc" }, select: { periodEnd: true } });
    await enqueueEvent(tx, {
      aggregateType: "AccountingPeriodClose", aggregateId: latest.id, eventType: "period.reopened", dedupeKey: `period.reopened:${latest.id}`,
      businessUnitId, correlationId: `${latest.businessUnit.code}:${periodEnd}`,
      payload: {
        businessUnit: latest.businessUnit.code, reopened: periodEnd, closedThrough: previous ? toDiliKeyOfDate(previous.periodEnd) : null,
        reason: reason.trim().slice(0, 500),
      },
    });
    await auditAs(tx, actor, {
      action: "period.reopen", entityType: "BusinessUnit", entityId: businessUnitId,
      before: { periodEnd, stockValue: latest.stockValue.toFixed(2) }, after: { reopened: true, reason: reason.trim().slice(0, 500) },
    });
    return { periodEnd };
  });
}

/** A DATE column comes back as midnight UTC of that day. */
function toDiliKeyOfDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function listPeriodCloses(unitIds: string[], take = 36) {
  return getDb().accountingPeriodClose.findMany({
    where: { businessUnitId: { in: unitIds } },
    orderBy: [{ periodEnd: "desc" }, { businessUnitId: "asc" }],
    take,
    include: { businessUnit: { select: { code: true, name: true, currency: true } }, closedBy: { select: { name: true } } },
  });
}
