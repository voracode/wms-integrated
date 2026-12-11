import "server-only";

import { Prisma } from "@/generated/prisma/client";

import { getDb } from "../db";
import { OPEN_ORDER_STATUSES } from "../dashboard";
import { parseDateOnly } from "../datetime";

import { changePercent, percent, ratio } from "./kpi";
import { periodDayKeys, previousPeriod, type Period } from "./period";

/**
 * Operational analytics for a window of Dili days and a set of warehouses (always the caller's scope, never an id taken
 * from the client). Every figure is a plain aggregate of what the WMS already records; nothing is estimated except the
 * two stock-value ratios, which say so.
 *
 * Timestamps are bound as ISO strings cast to `timestamptz` and then taken as UTC, so the result never depends on the
 * time zone of the database session or the driver.
 */

export interface OverviewAccess {
  /** Stock value, COGS and turnover (FINANCE_AUDITOR, managers, administrators). */
  finance: boolean;
}

export interface DailyPoint {
  /** Dili calendar day, "YYYY-MM-DD". */
  day: string;
  created: number;
  shipped: number;
}

export interface OverviewData {
  period: Period;
  orders: {
    created: number;
    previousCreated: number;
    createdChange: number | null;
    cancelled: number;
    shipped: number;
    previousShipped: number;
    shippedChange: number | null;
    /** Shipped on or before the SLA deadline, % of shipped. */
    onTimePercent: number | null;
    avgCycleHours: number | null;
    medianCycleHours: number | null;
    /** Shipped quantity ÷ ordered quantity (cancelled lines count as shortfall) of the orders shipped in the window, %. */
    fillRatePercent: number | null;
    daily: DailyPoint[];
    byChannel: { code: string; name: string; orders: number }[];
    /** Right now (not windowed): open orders and how many are past their SLA. */
    backlog: { open: number; breached: number };
  };
  inbound: {
    receipts: number;
    units: number;
    /** Receipts received at the dock on or before the PO's expected date, % of receipts that have one. */
    onTimePercent: number | null;
    /** Damaged + quarantined ÷ received quantity, %. */
    rejectPercent: number | null;
  };
  accuracy: {
    countedLines: number;
    exactLines: number;
    /** Count lines with no variance, % of approved lines. */
    accuracyPercent: number | null;
    /** Σ |variance value|, only for callers who may see money. */
    absVarianceValue: string | null;
  };
  returns: { requested: number; ratePercent: number | null };
  finance: {
    stockValue: string;
    cogs: string;
    /** COGS ÷ current stock value, annualised (an approximation: today's value stands for the average). */
    annualisedTurnover: number | null;
    /** Current stock value ÷ average daily COGS in the window. */
    daysOfSupply: number | null;
  } | null;
  topSkus: { skuId: string; code: string; name: string; units: number }[];
}

/** An ISO instant as a UTC `timestamp`, comparable with Prisma's `timestamp(3)` columns. */
const at = (instant: Date) => Prisma.sql`(${instant.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
/** A `timestamp` column (stored as UTC) as its Dili calendar day, "YYYY-MM-DD". */
const diliDay = (column: Prisma.Sql) => Prisma.sql`to_char(((${column} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dili'), 'YYYY-MM-DD')`;
const num = (value: Prisma.Decimal | number | bigint | null | undefined): number => (value === null || value === undefined ? 0 : Number(value));

async function dailySeries(table: Prisma.Sql, column: Prisma.Sql, ids: string[], period: Period): Promise<Map<string, number>> {
  const rows = await getDb().$queryRaw<{ day: string; n: number }[]>`
    SELECT ${diliDay(column)} AS day, count(*)::int AS n
      FROM ${table}
     WHERE "warehouseId" = ANY(${ids}::uuid[]) AND ${column} >= ${at(period.from)} AND ${column} < ${at(period.to)}
     GROUP BY 1`;
  return new Map(rows.map((r) => [r.day, r.n]));
}

export async function getAnalyticsOverview(warehouseIds: string[], period: Period, access: OverviewAccess, now: Date = new Date()): Promise<OverviewData> {
  const db = getDb();
  const ids = warehouseIds;
  const inScope = { in: ids };
  const previous = previousPeriod(period);
  const created = (p: Period) => db.salesOrder.count({ where: { warehouseId: inScope, orderedAt: { gte: p.from, lt: p.to } } });
  const shippedIn = (p: Period) => db.salesOrder.count({ where: { warehouseId: inScope, shippedAt: { gte: p.from, lt: p.to } } });

  const [
    createdNow, createdBefore, shippedNow, shippedBefore, cancelled,
    cycle, fill, createdDaily, shippedDaily, channels, open, breached,
    receiptCount, receiptUnits, receiptTiming,
    countLines, exactLines, absVariance, rmas, topRows, valuation, cogs,
  ] = await Promise.all([
    created(period), created(previous), shippedIn(period), shippedIn(previous),
    db.salesOrder.count({ where: { warehouseId: inScope, cancelledAt: { gte: period.from, lt: period.to } } }),
    db.$queryRaw<{ ontime: number; total: number; avg: number | null; median: number | null }[]>`
      SELECT count(*) FILTER (WHERE "shippedAt" <= "slaDueAt")::int AS ontime, count(*)::int AS total,
             avg(extract(epoch FROM ("shippedAt" - "orderedAt"))) / 3600 AS avg,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("shippedAt" - "orderedAt"))) / 3600 AS median
        FROM sales_orders
       WHERE "warehouseId" = ANY(${ids}::uuid[]) AND "shippedAt" >= ${at(period.from)} AND "shippedAt" < ${at(period.to)}`,
    db.salesOrderLine.aggregate({ where: { salesOrder: { warehouseId: inScope, shippedAt: { gte: period.from, lt: period.to } } }, _sum: { qtyShipped: true, qtyOrdered: true, qtyCancelled: true } }),
    dailySeries(Prisma.sql`sales_orders`, Prisma.sql`"orderedAt"`, ids, period),
    dailySeries(Prisma.sql`sales_orders`, Prisma.sql`"shippedAt"`, ids, period),
    db.salesOrder.groupBy({ by: ["salesChannelId"], where: { warehouseId: inScope, orderedAt: { gte: period.from, lt: period.to } }, _count: { _all: true } }),
    db.salesOrder.count({ where: { warehouseId: inScope, status: { in: OPEN_ORDER_STATUSES } } }),
    db.salesOrder.count({ where: { warehouseId: inScope, status: { in: OPEN_ORDER_STATUSES }, slaDueAt: { lt: now } } }),

    // A receipt counts on the day the goods were received at the dock (not when the last putaway finished).
    db.goodsReceipt.count({ where: { warehouseId: inScope, receivedAt: { gte: period.from, lt: period.to } } }),
    db.goodsReceiptLine.aggregate({ where: { goodsReceipt: { warehouseId: inScope, receivedAt: { gte: period.from, lt: period.to } } }, _sum: { qtyReceived: true, qtyDamaged: true, qtyQuarantined: true } }),
    db.$queryRaw<{ total: number; ontime: number }[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE (((g."receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Dili'))::date <= p."expectedDate")::int AS ontime
        FROM goods_receipts g JOIN purchase_orders p ON p.id = g."purchaseOrderId"
       WHERE g."warehouseId" = ANY(${ids}::uuid[]) AND p."expectedDate" IS NOT NULL
         AND g."receivedAt" >= ${at(period.from)} AND g."receivedAt" < ${at(period.to)}`,

    db.stockCountLine.count({ where: { varianceQty: { not: null }, stockCount: { warehouseId: inScope, status: "APPROVED", approvedAt: { gte: period.from, lt: period.to } } } }),
    db.stockCountLine.count({ where: { varianceQty: 0, stockCount: { warehouseId: inScope, status: "APPROVED", approvedAt: { gte: period.from, lt: period.to } } } }),
    access.finance
      ? db.$queryRaw<{ total: Prisma.Decimal | null }[]>`
          SELECT sum(abs(l."varianceValue")) AS total
            FROM stock_count_lines l JOIN stock_counts c ON c.id = l."stockCountId"
           WHERE c."warehouseId" = ANY(${ids}::uuid[]) AND c.status = 'APPROVED' AND l."varianceValue" IS NOT NULL
             AND c."approvedAt" >= ${at(period.from)} AND c."approvedAt" < ${at(period.to)}`
      : Promise.resolve(null),
    db.rma.count({ where: { warehouseId: inScope, requestedAt: { gte: period.from, lt: period.to } } }),
    db.$queryRaw<{ skuId: string; code: string; name: string; units: Prisma.Decimal }[]>`
      SELECT l."skuId", s.code, s.name, sum(l."qtyShipped") AS units
        FROM sales_order_lines l JOIN sales_orders o ON o.id = l."salesOrderId" JOIN skus s ON s.id = l."skuId"
       WHERE o."warehouseId" = ANY(${ids}::uuid[]) AND o."shippedAt" >= ${at(period.from)} AND o."shippedAt" < ${at(period.to)} AND l."qtyShipped" > 0
       GROUP BY l."skuId", s.code, s.name
       ORDER BY units DESC, s.code
       LIMIT 10`,
    access.finance ? db.inventoryValuation.aggregate({ where: { warehouseId: inScope }, _sum: { totalValue: true } }) : Promise.resolve(null),
    access.finance
      ? db.journalEntry.groupBy({ by: ["referenceType"], where: { warehouseId: inScope, type: "COGS", entryDate: { gte: parseDateOnly(period.fromKey), lte: parseDateOnly(period.toKey) } }, _sum: { totalAmount: true } })
      : Promise.resolve(null),
  ]);

  const channelRows = channels.length
    ? await db.salesChannel.findMany({ where: { id: { in: channels.map((c) => c.salesChannelId) } }, select: { id: true, code: true, name: true } })
    : [];
  const channelOf = new Map(channelRows.map((c) => [c.id, c]));

  const cycleRow = cycle[0];
  // Against what the customer ORDERED: a line cancelled for lack of stock is a shortfall, not a smaller order.
  const ordered = num(fill._sum.qtyOrdered);
  const received = num(receiptUnits._sum.qtyReceived);
  const timing = receiptTiming[0];

  let financeBlock: OverviewData["finance"] = null;
  if (access.finance && valuation && cogs) {
    const value = num(valuation._sum.totalValue);
    // A shipment books cost of goods sold; a return reverses part of it (its journal has the same type and a positive amount).
    const net = cogs.reduce((sum, row) => sum.add(row.referenceType === "RMA" ? new Prisma.Decimal(row._sum.totalAmount ?? 0).neg() : (row._sum.totalAmount ?? 0)), new Prisma.Decimal(0));
    const cost = net.toNumber();
    financeBlock = {
      stockValue: (valuation._sum.totalValue ?? new Prisma.Decimal(0)).toFixed(2),
      cogs: net.toFixed(2),
      annualisedTurnover: value > 0 ? ratio((cost / value) * (365 / period.days), 1, 2) : null,
      daysOfSupply: cost > 0 ? ratio(value, cost / period.days, 1) : null,
    };
  }

  return {
    period,
    orders: {
      created: createdNow,
      previousCreated: createdBefore,
      createdChange: changePercent(createdNow, createdBefore),
      cancelled,
      shipped: shippedNow,
      previousShipped: shippedBefore,
      shippedChange: changePercent(shippedNow, shippedBefore),
      onTimePercent: cycleRow ? percent(cycleRow.ontime, cycleRow.total) : null,
      avgCycleHours: cycleRow?.avg === null || cycleRow?.avg === undefined ? null : ratio(Number(cycleRow.avg), 1, 1),
      medianCycleHours: cycleRow?.median === null || cycleRow?.median === undefined ? null : ratio(Number(cycleRow.median), 1, 1),
      fillRatePercent: percent(num(fill._sum.qtyShipped), ordered),
      daily: periodDayKeys(period).map((day) => ({ day, created: createdDaily.get(day) ?? 0, shipped: shippedDaily.get(day) ?? 0 })),
      byChannel: channels
        .map((c) => ({ code: channelOf.get(c.salesChannelId)?.code ?? "?", name: channelOf.get(c.salesChannelId)?.name ?? "?", orders: c._count._all }))
        .sort((a, b) => b.orders - a.orders || a.code.localeCompare(b.code)),
      backlog: { open, breached },
    },
    inbound: {
      receipts: receiptCount,
      units: received,
      onTimePercent: timing ? percent(timing.ontime, timing.total) : null,
      rejectPercent: percent(num(receiptUnits._sum.qtyDamaged) + num(receiptUnits._sum.qtyQuarantined), received),
    },
    accuracy: {
      countedLines: countLines,
      exactLines,
      accuracyPercent: percent(exactLines, countLines),
      absVarianceValue: access.finance ? new Prisma.Decimal(absVariance?.[0]?.total ?? 0).toFixed(2) : null,
    },
    returns: { requested: rmas, ratePercent: percent(rmas, shippedNow) },
    finance: financeBlock,
    topSkus: topRows.map((r) => ({ skuId: r.skuId, code: r.code, name: r.name, units: num(r.units) })),
  };
}
