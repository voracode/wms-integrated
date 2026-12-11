import "server-only";

import type { AbcClass } from "@/generated/prisma/client";

import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

import { classifyAbc, DEFAULT_ABC_THRESHOLDS, validAbcThresholds, type AbcClassName, type AbcRow, type AbcThresholds } from "./kpi";
import type { Period } from "./period";

/**
 * ABC (Pareto) analysis: SKUs ranked by what they consumed in the window — units shipped × unit cost — and cut at the
 * configured cumulative shares (setting `analytics.abc.thresholds`, default 80 / 95). The cost is the average unit
 * cost the books hold for the warehouses in scope, falling back to the SKU's standard cost.
 */

export const ABC_SETTING_KEY = "analytics.abc.thresholds";

export interface AbcSkuRow extends AbcRow {
  name: string;
  units: number;
  unitCost: number;
  /** The class stored on the SKU today (null = never classified). */
  currentClass: AbcClass | null;
}

export interface AbcReport {
  thresholds: AbcThresholds;
  rows: AbcSkuRow[];
  summary: Record<AbcClassName, { skus: number; value: number; share: number }>;
  /** SKUs whose stored class differs from this analysis. */
  changes: number;
}

export async function getAbcThresholds(): Promise<AbcThresholds> {
  const setting = await getDb().systemSetting.findUnique({ where: { key: ABC_SETTING_KEY }, select: { value: true } });
  const value = setting?.value as Partial<AbcThresholds> | null | undefined;
  if (value && typeof value.a === "number" && typeof value.b === "number") {
    const candidate = { a: value.a, b: value.b };
    if (validAbcThresholds(candidate)) return candidate;
  }
  return DEFAULT_ABC_THRESHOLDS;
}

export async function getAbcReport(warehouseIds: string[], period: Period): Promise<AbcReport> {
  const db = getDb();
  const thresholds = await getAbcThresholds();

  const [skus, shipped, valuation] = await Promise.all([
    db.sku.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true, name: true, standardCost: true, abcClass: true } }),
    db.$queryRaw<{ skuId: string; units: number }[]>`
      SELECT l."skuId", sum(l."qtyShipped")::float8 AS units
        FROM sales_order_lines l JOIN sales_orders o ON o.id = l."salesOrderId"
       WHERE o."warehouseId" = ANY(${warehouseIds}::uuid[])
         AND o."shippedAt" >= ${period.from.toISOString()}::timestamptz AT TIME ZONE 'UTC'
         AND o."shippedAt" < ${period.to.toISOString()}::timestamptz AT TIME ZONE 'UTC'
         AND l."qtyShipped" > 0
       GROUP BY l."skuId"`,
    db.inventoryValuation.groupBy({ by: ["skuId"], where: { warehouseId: { in: warehouseIds } }, _sum: { qtyOnHand: true, totalValue: true } }),
  ]);
  const unitsOf = new Map(shipped.map((r) => [r.skuId, Number(r.units)]));
  const costOf = new Map(
    valuation.flatMap((v) => {
      const qty = Number(v._sum.qtyOnHand ?? 0);
      return qty > 0 ? [[v.skuId, Number(v._sum.totalValue ?? 0) / qty] as const] : [];
    }),
  );

  const meta = new Map(skus.map((s) => [s.id, s]));
  const ranked = classifyAbc(
    skus.map((s) => {
      const unitCost = costOf.get(s.id) ?? Number(s.standardCost);
      return { id: s.id, code: s.code, value: (unitsOf.get(s.id) ?? 0) * unitCost };
    }),
    thresholds,
  );

  const rows: AbcSkuRow[] = ranked.map((r) => {
    const sku = meta.get(r.id)!;
    return { ...r, name: sku.name, units: unitsOf.get(r.id) ?? 0, unitCost: costOf.get(r.id) ?? Number(sku.standardCost), currentClass: sku.abcClass };
  });

  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const summary = { A: { skus: 0, value: 0, share: 0 }, B: { skus: 0, value: 0, share: 0 }, C: { skus: 0, value: 0, share: 0 } };
  for (const r of rows) {
    summary[r.abc].skus++;
    summary[r.abc].value += r.value;
  }
  for (const key of ["A", "B", "C"] as const) summary[key].share = total > 0 ? Math.round((summary[key].value / total) * 1000) / 10 : 0;

  return { thresholds, rows, summary, changes: rows.filter((r) => r.currentClass !== r.abc).length };
}

/**
 * Store the analysis on the SKUs (`abcClass`, `abcClassifiedAt`) so lists and slotting can use it. The class lives on
 * the SKU, which is shared by every warehouse, so it is always computed from ALL active warehouses (never from one
 * warehouse's slice, which would turn everything the others sell into class C) and only by someone who may see all of
 * them. One audit row records the numbers.
 */
export async function applyAbcClassification(actor: Actor, period: Period): Promise<{ updated: number; counts: Record<AbcClassName, number> }> {
  requireCan(actor, "masterdata.manage");
  if (!actor.allWarehouses) throw new DomainError("forbidden");
  const db = getDb();
  const warehouseIds = (await db.warehouse.findMany({ where: { isActive: true }, select: { id: true } })).map((w) => w.id);
  if (warehouseIds.length === 0) throw new DomainError("forbidden");
  const report = await getAbcReport(warehouseIds, period);
  const now = new Date();
  const counts = { A: report.summary.A.skus, B: report.summary.B.skus, C: report.summary.C.skus };

  const updated = await db.$transaction(async (tx) => {
    let changed = 0;
    for (const abc of ["A", "B", "C"] as const) {
      const ids = report.rows.filter((r) => r.abc === abc && r.currentClass !== abc).map((r) => r.id);
      if (ids.length === 0) continue;
      changed += (await tx.sku.updateMany({ where: { id: { in: ids } }, data: { abcClass: abc, abcClassifiedAt: now } })).count;
    }
    await auditAs(tx, actor, {
      action: "analytics.abc_apply", entityType: "Sku", entityId: null,
      after: { period: { from: period.fromKey, to: period.toKey }, thresholds: { a: report.thresholds.a, b: report.thresholds.b }, counts, changed },
    });
    return changed;
  });
  return { updated, counts };
}
