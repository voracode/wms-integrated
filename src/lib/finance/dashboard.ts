import { Prisma } from "@/generated/prisma/client";

import { toDiliDateKey } from "../datetime";
import { getDb } from "../db";
import { getGlAccounts } from "../accounting";
import { stockValueAt } from "./periods";

/**
 * The group's finance at a glance, month by month: what each unit is owed by (or owes) the other units, from the
 * intercompany journals, and the value of each unit's stock at the end of each month, as fixed by its month-end close.
 */

export const TREND_MONTHS = [6, 12, 24] as const;
export type TrendMonths = (typeof TREND_MONTHS)[number];

export interface UnitMonth {
  /** Net intercompany position at the end of the month: receivable - payable (+ = the other units owe this unit). */
  net: Prisma.Decimal;
  /** Stock value at the end of the month: the closing figure of a closed month, the live value for the current month, else null. */
  stock: Prisma.Decimal | null;
  /** The stock value is the frozen closing figure (false: live, or no close). */
  closed: boolean;
}

export interface GroupFinanceTrend {
  /** Calendar months (YYYY-MM), oldest first; the last is the current month in Dili. */
  months: string[];
  units: { id: string; code: string; name: string }[];
  /** unitId → one entry per month, in the order of `months`. */
  byUnit: Map<string, UnitMonth[]>;
}

/** The `count` months up to and including the month of `todayKey`, oldest first. */
export function trailingMonths(todayKey: string, count: number): string[] {
  const year = Number(todayKey.slice(0, 4));
  const month = Number(todayKey.slice(5, 7)) - 1;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(year, month - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Last calendar day of a month (YYYY-MM-DD). */
function monthEnd(month: string): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return d.toISOString().slice(0, 10);
}

export async function groupFinanceTrend(unitIds: string[], count: TrendMonths, now: Date = new Date()): Promise<GroupFinanceTrend> {
  const db = getDb();
  const todayKey = toDiliDateKey(now);
  const months = trailingMonths(todayKey, count);
  const units = await db.businessUnit.findMany({ where: { id: { in: unitIds } }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } });
  const byUnit = new Map<string, UnitMonth[]>();
  if (units.length === 0) return { months, units, byUnit };

  const gl = await getGlAccounts(db);
  const first = `${months[0]}-01`;
  const last = monthEnd(months[months.length - 1]!);
  const ids = units.map((u) => u.id);

  // Movement of the net position per unit and month, plus everything before the first month as the opening.
  const moves = await db.$queryRaw<{ unit_id: string; month: string; net: Prisma.Decimal | null }[]>`
    SELECT e."businessUnitId"::text AS unit_id,
           CASE WHEN e."entryDate" < ${first}::date THEN 'opening' ELSE to_char(e."entryDate", 'YYYY-MM') END AS month,
           sum(CASE WHEN l."accountCode" = ${gl.intercompanyReceivable.code} THEN l."debit" - l."credit"
                    WHEN l."accountCode" = ${gl.intercompanyPayable.code} THEN l."debit" - l."credit"
                    ELSE 0 END) AS net
      FROM "journal_entries" e JOIN "journal_lines" l ON l."journalEntryId" = e."id"
     WHERE e."counterpartyUnitId" IS NOT NULL
       AND e."businessUnitId" = ANY(${ids}::uuid[])
       AND e."entryDate" <= ${last}::date
     GROUP BY 1, 2`;
  const move = new Map(moves.map((m) => [`${m.unit_id}|${m.month}`, new Prisma.Decimal(m.net ?? 0)]));

  const closes = await db.accountingPeriodClose.findMany({
    where: { businessUnitId: { in: ids }, periodEnd: { gte: new Date(`${first}T00:00:00Z`), lte: new Date(`${last}T00:00:00Z`) } },
    select: { businessUnitId: true, periodEnd: true, stockValue: true },
  });
  const closed = new Map(closes.map((c) => [`${c.businessUnitId}|${c.periodEnd.toISOString().slice(0, 7)}`, c.stockValue]));
  const current = months[months.length - 1]!;

  // Today's stock value of each unit, side by side (each is one aggregate over the unit's stock ledger).
  const lives = await Promise.all(units.map((u) => stockValueAt(db, u.id, todayKey)));
  for (const [index, unit] of units.entries()) {
    let net = move.get(`${unit.id}|opening`) ?? new Prisma.Decimal(0);
    const live = lives[index]!;
    byUnit.set(
      unit.id,
      months.map((month) => {
        net = net.add(move.get(`${unit.id}|${month}`) ?? 0);
        const frozen = closed.get(`${unit.id}|${month}`);
        const stock = frozen ?? (month === current ? live : null);
        return { net: net.toDecimalPlaces(2), stock: stock ? new Prisma.Decimal(stock).toDecimalPlaces(2) : null, closed: !!frozen };
      }),
    );
  }
  return { months, units, byUnit };
}
