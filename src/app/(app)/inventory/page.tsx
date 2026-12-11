import { AlertTriangle, Boxes, CalendarClock, Coins, PackageX, ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { KpiCard } from "@/components/data/kpi-card";
import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { addDaysToDateOnly, formatTime, todayInDili } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inventory";
const CONFIG: ListConfig = { sortKeys: ["code", "name"], defaultSort: "code", filterKeys: ["stock"] };
const EXPIRY_WARNING_DAYS = 30;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("inventoryOverview") };
}

interface Position {
  onHand: number;
  available: number;
  allocated: number;
  held: number;
  reorderPoint: number;
}

export default async function InventoryOverviewPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("inventory.view");
  const raw = await searchParams;
  const [t, tc, locale, scope] = await Promise.all([getTranslations("inventory.overview"), getTranslations("common"), getLocale(), getWarehouseScope()]);
  const db = getDb();
  const now = new Date();

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;

  // Stock position per SKU across the warehouses in scope, from the live balances.
  const balances = await db.stockBalance.groupBy({
    by: ["skuId", "status"],
    where: { warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } },
    _sum: { qtyOnHand: true, qtyAllocated: true },
  });
  const settings = await db.skuWarehouseSetting.groupBy({ by: ["skuId"], where: { warehouseId: { in: scope.ids } }, _sum: { reorderPoint: true } });

  const positions = new Map<string, Position>();
  const position = (skuId: string): Position => {
    let p = positions.get(skuId);
    if (!p) positions.set(skuId, (p = { onHand: 0, available: 0, allocated: 0, held: 0, reorderPoint: 0 }));
    return p;
  };
  for (const row of balances) {
    const p = position(row.skuId);
    const onHand = row._sum.qtyOnHand?.toNumber() ?? 0;
    const allocated = row._sum.qtyAllocated?.toNumber() ?? 0;
    p.onHand += onHand;
    if (row.status === "AVAILABLE") {
      p.available += onHand - allocated;
      p.allocated += allocated;
    } else {
      p.held += onHand;
    }
  }
  for (const row of settings) position(row.skuId).reorderPoint = row._sum.reorderPoint?.toNumber() ?? 0;

  const like = { contains: q, mode: "insensitive" as const };
  // SKUs of the units in scope (their stock can only be in those units' warehouses anyway).
  const units = await unitWhere();
  const skus = await db.sku.findMany({
    where: {
      status: { not: "DISCONTINUED" },
      ...units,
      ...(q ? { OR: [{ code: like }, { name: like }, { barcodes: { some: { barcode: { contains: q } } } }] } : {}),
    },
    orderBy: [{ [parsed.sort]: parsed.dir }, { id: "asc" }],
    select: { id: true, code: true, name: true, baseUom: true },
  });

  const stateOf = (p: Position): "out" | "low" | "ok" => (p.available <= 0 ? "out" : p.reorderPoint > 0 && p.available <= p.reorderPoint ? "low" : "ok");
  const empty: Position = { onHand: 0, available: 0, allocated: 0, held: 0, reorderPoint: 0 };
  const rows = skus
    .map((sku) => ({ sku, p: positions.get(sku.id) ?? empty }))
    // A SKU with no stock and no reorder rule anywhere is simply not stocked here: leave it out unless searched for.
    .filter(({ p }) => q || p.onHand > 0 || p.reorderPoint > 0)
    .filter(({ p }) => {
      if (filters.stock === "out") return stateOf(p) === "out";
      if (filters.stock === "low") return stateOf(p) === "low";
      if (filters.stock === "held") return p.held > 0;
      return true;
    });

  const total = rows.length;
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const { skip, take } = pageWindow(params);
  const page = rows.slice(skip, skip + take);

  // Headline figures.
  // The same population as the table (live SKUs that are stocked here), so the cards and the list always agree.
  const liveIds = new Set((await db.sku.findMany({ where: { status: { not: "DISCONTINUED" }, ...units }, select: { id: true } })).map((s) => s.id));
  const all = [...positions.entries()].filter(([skuId, p]) => liveIds.has(skuId) && (p.onHand > 0 || p.reorderPoint > 0)).map(([, p]) => p);
  const sum = (pick: (p: Position) => number) => all.reduce((s, p) => s + pick(p), 0);
  const lowCount = all.filter((p) => stateOf(p) === "low").length;
  const outCount = all.filter((p) => stateOf(p) === "out").length;
  const today = todayInDili(now);
  const expiring = await db.batch.count({
    where: {
      expiryDate: { gte: today, lte: addDaysToDateOnly(today, EXPIRY_WARNING_DAYS) },
      stockBalances: { some: { warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } } },
    },
  });
  const expired = await db.batch.count({
    where: { expiryDate: { lt: today }, stockBalances: { some: { warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } } } },
  });
  const valuation = can(session.user.role, "valuation.view")
    ? await db.inventoryValuation.aggregate({ where: { warehouseId: { in: scope.ids } }, _sum: { totalValue: true } })
    : null;

  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero
        title={t("title")}
        description={t("description", { warehouse: scope.current?.name ?? tc("all"), time: formatTime(now, locale, { seconds: true }) })}
      />

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard rich icon={Boxes} accent="navy" label={t("kpis.onHand")} value={formatQuantity(sum((p) => p.onHand), locale)} hint={t("kpis.onHandHint", { allocated: formatQuantity(sum((p) => p.allocated), locale) })} />
        <KpiCard rich icon={ShieldAlert} accent="teal" label={t("kpis.held")} value={formatQuantity(sum((p) => p.held), locale)} hint={t("kpis.heldHint")} />
        <KpiCard
          rich
          icon={AlertTriangle}
          accent="amber"
          label={t("kpis.lowStock")}
          value={String(lowCount + outCount)}
          tone={outCount > 0 ? "danger" : lowCount > 0 ? "warning" : undefined}
          hint={t("kpis.lowStockHint", { low: lowCount, out: outCount })}
        />
        {valuation ? (
          <KpiCard rich icon={Coins} accent="navy" label={t("kpis.value")} value={formatUSD(valuation._sum.totalValue ?? 0)} hint={t("kpis.valueHint")} />
        ) : (
          <KpiCard rich icon={CalendarClock} accent="navy" label={t("kpis.expiring")} value={String(expiring)} tone={expired > 0 ? "danger" : undefined} hint={t("kpis.expiringHint", { days: EXPIRY_WARNING_DAYS, expired })} />
        )}
      </section>

      {(expiring > 0 || expired > 0) && can(session.user.role, "inventory.batches.view") && (
        <Link
          href="/inventory/batches"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-sm font-medium text-warning hover:bg-warning/15"
        >
          <CalendarClock className="size-4 shrink-0" aria-hidden />
          {t("expiryAlert", { expiring, expired, days: EXPIRY_WARNING_DAYS })}
        </Link>
      )}

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:5]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              {
                name: "stock",
                label: t("filterStock"),
                options: [
                  { value: "low", label: t("filters.low") },
                  { value: "out", label: t("filters.out") },
                  { value: "held", label: t("filters.held") },
                ],
              },
            ]}
          />
        </div>

        {page.length === 0 ? (
          <EmptyState icon={PackageX} title={q || filters.stock ? tc("noResults") : t("empty")} description={q || filters.stock ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.sku"), "code")}
                <TableHead className="text-right">{t("columns.onHand")}</TableHead>
                <TableHead className="text-right">{t("columns.available")}</TableHead>
                <TableHead className="text-right">{t("columns.allocated")}</TableHead>
                <TableHead className="text-right">{t("columns.held")}</TableHead>
                <TableHead className="text-right">{t("columns.reorderPoint")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.map(({ sku, p }) => {
                const state = stateOf(p);
                return (
                  <TableRow key={sku.id}>
                    <TableCell>
                      <Link href={`/inventory/stock/${sku.id}`} className="font-mono font-medium text-primary hover:underline">
                        {sku.code}
                      </Link>
                      <span className="ml-2 text-muted-foreground">{sku.name}</span>
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(p.onHand, locale)}</TableCell>
                    <TableCell className="tabular text-right font-medium">{formatQuantity(p.available, locale)}</TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(p.allocated, locale)}</TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(p.held, locale)}</TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{p.reorderPoint > 0 ? formatQuantity(p.reorderPoint, locale) : "—"}</TableCell>
                    <TableCell>
                      {state === "out" ? (
                        <Badge variant="outline" className="border-destructive/35 bg-destructive/10 text-destructive">{t("state.out")}</Badge>
                      ) : state === "low" ? (
                        <Badge variant="outline" className="border-warning/35 bg-warning/10 text-warning">{t("state.low")}</Badge>
                      ) : (
                        <Badge variant="outline" className="border-success/30 bg-success/10 text-success">{t("state.ok")}</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
