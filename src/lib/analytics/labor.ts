import "server-only";

import { Prisma, type LaborActivity } from "@/generated/prisma/client";

import { getDb } from "../db";

import { addLabor, EMPTY_LABOR, laborRates, type LaborRates, type LaborTotals } from "./kpi";
import { periodDayKeys, type Period } from "./period";

/**
 * Labor KPIs from `labor_logs` (written by receiving, QC, putaway, picking, packing, shipping and counting): how much
 * each person and each activity handled, how fast and with how many errors. Rates are computed over timed records only
 * (a record without a duration still counts as a task and its units, but not towards speed).
 */

export const LABOR_ACTIVITIES: readonly LaborActivity[] = ["RECEIVING", "QC", "PUTAWAY", "PICKING", "PACKING", "SHIPPING", "COUNTING"];

export interface LaborFilters {
  activity?: LaborActivity;
  userId?: string;
}

export interface LaborLine extends LaborTotals, LaborRates {}

export interface LaborReport {
  totals: LaborLine;
  byActivity: (LaborLine & { activity: LaborActivity })[];
  byUser: (LaborLine & { userId: string; name: string; employeeCode: string | null; isActive: boolean; activities: Partial<Record<LaborActivity, LaborLine>> })[];
  daily: { day: string; units: number; hours: number }[];
}

const line = (totals: LaborTotals): LaborLine => ({ ...totals, ...laborRates(totals) });

export function isLaborActivity(value: unknown): value is LaborActivity {
  return typeof value === "string" && (LABOR_ACTIVITIES as readonly string[]).includes(value);
}

export async function getLaborReport(warehouseIds: string[], period: Period, filters: LaborFilters = {}): Promise<LaborReport> {
  const db = getDb();
  const where: Prisma.LaborLogWhereInput = {
    warehouseId: { in: warehouseIds },
    startedAt: { gte: period.from, lt: period.to },
    ...(filters.activity ? { activity: filters.activity } : {}),
    ...(filters.userId ? { userId: filters.userId } : {}),
  };

  const [all, timed, daily] = await Promise.all([
    db.laborLog.groupBy({ by: ["userId", "activity"], where, _count: { _all: true }, _sum: { units: true, errors: true, durationSeconds: true } }),
    db.laborLog.groupBy({ by: ["userId", "activity"], where: { ...where, durationSeconds: { not: null } }, _count: { _all: true }, _sum: { units: true } }),
    db.$queryRaw<{ day: string; units: Prisma.Decimal; seconds: bigint | null }[]>`
      SELECT to_char((("startedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dili'), 'YYYY-MM-DD') AS day,
             sum(units) AS units, sum("durationSeconds")::bigint AS seconds
        FROM labor_logs
       WHERE "warehouseId" = ANY(${warehouseIds}::uuid[])
         AND "startedAt" >= (${period.from.toISOString()}::timestamptz AT TIME ZONE 'UTC')
         AND "startedAt" < (${period.to.toISOString()}::timestamptz AT TIME ZONE 'UTC')
         ${filters.activity ? Prisma.sql`AND activity = ${filters.activity}::"LaborActivity"` : Prisma.empty}
         ${filters.userId ? Prisma.sql`AND "userId" = ${filters.userId}::uuid` : Prisma.empty}
       GROUP BY 1`,
  ]);

  const timedCount = new Map(timed.map((t) => [`${t.userId}|${t.activity}`, { tasks: t._count._all, units: Number(t._sum.units ?? 0) }]));
  const cells = all.map((row) => ({
    userId: row.userId,
    activity: row.activity,
    totals: {
      tasks: row._count._all,
      units: Number(row._sum.units ?? 0),
      timedUnits: timedCount.get(`${row.userId}|${row.activity}`)?.units ?? 0,
      seconds: row._sum.durationSeconds ?? 0,
      timedTasks: timedCount.get(`${row.userId}|${row.activity}`)?.tasks ?? 0,
      errors: row._sum.errors ?? 0,
    } satisfies LaborTotals,
  }));

  const users = cells.length
    ? await db.user.findMany({ where: { id: { in: [...new Set(cells.map((c) => c.userId))] } }, select: { id: true, name: true, employeeCode: true, isActive: true } })
    : [];
  const userOf = new Map(users.map((u) => [u.id, u]));

  const byActivityTotals = new Map<LaborActivity, LaborTotals>();
  const byUserTotals = new Map<string, { total: LaborTotals; activities: Map<LaborActivity, LaborTotals> }>();
  let grand = EMPTY_LABOR;
  for (const cell of cells) {
    grand = addLabor(grand, cell.totals);
    byActivityTotals.set(cell.activity, addLabor(byActivityTotals.get(cell.activity) ?? EMPTY_LABOR, cell.totals));
    const entry = byUserTotals.get(cell.userId) ?? { total: EMPTY_LABOR, activities: new Map<LaborActivity, LaborTotals>() };
    entry.total = addLabor(entry.total, cell.totals);
    entry.activities.set(cell.activity, cell.totals);
    byUserTotals.set(cell.userId, entry);
  }

  const dailyOf = new Map(daily.map((d) => [d.day, { units: Number(d.units ?? 0), hours: Number(d.seconds ?? 0) / 3600 }]));
  return {
    totals: line(grand),
    byActivity: LABOR_ACTIVITIES.filter((a) => byActivityTotals.has(a)).map((activity) => ({ activity, ...line(byActivityTotals.get(activity)!) })),
    byUser: [...byUserTotals.entries()]
      .map(([userId, entry]) => {
        const user = userOf.get(userId);
        return {
          userId,
          name: user?.name ?? "—",
          employeeCode: user?.employeeCode ?? null,
          isActive: user?.isActive ?? false,
          ...line(entry.total),
          activities: Object.fromEntries([...entry.activities.entries()].map(([activity, totals]) => [activity, line(totals)])) as Partial<Record<LaborActivity, LaborLine>>,
        };
      })
      .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name)),
    daily: periodDayKeys(period).map((day) => ({ day, units: Math.round((dailyOf.get(day)?.units ?? 0) * 1000) / 1000, hours: Math.round((dailyOf.get(day)?.hours ?? 0) * 100) / 100 })),
  };
}
