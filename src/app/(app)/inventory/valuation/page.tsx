import { Coins, Layers, Scale } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { KpiCard } from "@/components/data/kpi-card";
import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHero } from "@/components/layout/page-hero";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import type { Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getUnitScope } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inventory/valuation";
const CONFIG: ListConfig = { sortKeys: ["totalValue", "qtyOnHand", "code"], defaultSort: "totalValue", defaultDir: "desc", filterKeys: ["method"] };
const METHODS = ["MOVING_AVERAGE", "FIFO"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("valuation") };
}

export default async function ValuationPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("valuation.view");
  const raw = await searchParams;
  const [t, tc, tCosting, locale, scope] = await Promise.all([
    getTranslations("inventory.valuation"),
    getTranslations("common"),
    getTranslations("costing"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const unitScope = await getUnitScope();

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const method = (METHODS as readonly string[]).includes(filters.method ?? "") ? (filters.method as (typeof METHODS)[number]) : undefined;
  const where: Prisma.InventoryValuationWhereInput = {
    warehouseId: { in: scope.ids },
    qtyOnHand: { gt: 0 },
    sku: { ...(method ? { costingMethod: method } : {}), ...(q ? { OR: [{ code: like }, { name: like }] } : {}) },
  };

  const db = getDb();
  const total = await db.inventoryValuation.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const rows = await db.inventoryValuation.findMany({
    where,
    orderBy: parsed.sort === "code" ? [{ sku: { code: parsed.dir } }, { warehouseId: "asc" }] : [{ [parsed.sort]: parsed.dir }, { sku: { code: "asc" } }, { warehouseId: "asc" }],
    ...pageWindow(params),
    include: { sku: { select: { id: true, code: true, name: true, costingMethod: true } }, warehouse: { select: { code: true } } },
  });

  const sums = await db.inventoryValuation.aggregate({ where, _sum: { totalValue: true, qtyOnHand: true } });
  const byWarehouse = scope.ids.length > 1
    ? await db.inventoryValuation.groupBy({ by: ["warehouseId"], where: { warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } }, _sum: { totalValue: true } })
    : [];
  const multi = scope.ids.length > 1;
  // Group mode: the stock value of each company, from its warehouses.
  const byUnit = !unitScope.current && unitScope.ids.length > 1
    ? unitScope.available
        .filter((u) => unitScope.ids.includes(u.id))
        .map((u) => ({
          ...u,
          value: byWarehouse
            .filter((row) => scope.available.find((w) => w.id === row.warehouseId)?.businessUnitId === u.id)
            .reduce((s, row) => s + (row._sum.totalValue?.toNumber() ?? 0), 0),
        }))
        .filter((u) => u.value > 0)
    : [];
  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          <Button asChild variant="secondary">
            <Link href="/inventory/valuation/inter-unit">
              <Scale aria-hidden />
              {t("interUnit")}
            </Link>
          </Button>
        }
      />

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {byUnit.length > 0 && (
          <Card className="dash-rise gap-2 bg-gradient-to-br from-brand-teal/[0.12] to-card py-5 sm:col-span-2 xl:col-span-3">
            <p className="px-5 text-sm font-medium text-muted-foreground">{t("byUnit")}</p>
            <ul className="grid gap-x-8 gap-y-1 px-5 sm:grid-cols-2 xl:grid-cols-4">
              {byUnit.map((u) => (
                <li key={u.id} className="flex items-center justify-between text-sm">
                  <span>
                    <span className="font-mono">{u.code}</span> <span className="text-muted-foreground">{u.name}</span>
                  </span>
                  <span className="tabular font-medium">{formatUSD(u.value)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <KpiCard rich icon={Coins} accent="teal" label={t("kpis.value")} value={formatUSD(sums._sum.totalValue ?? 0)} hint={t("kpis.valueHint")} />
        <KpiCard rich icon={Layers} accent="navy" label={t("kpis.units")} value={formatQuantity((sums._sum.qtyOnHand ?? 0).toString(), locale)} hint={t("kpis.unitsHint", { skus: total })} />
        {multi && (
          <Card className="dash-rise gap-2 bg-gradient-to-br from-brand-amber/[0.12] to-card py-5">
            <p className="px-5 text-sm font-medium text-muted-foreground">{t("byWarehouse")}</p>
            <ul className="space-y-1 px-5">
              {byWarehouse.map((row) => (
                <li key={row.warehouseId} className="flex items-center justify-between text-sm">
                  <span className="font-mono">{scope.available.find((w) => w.id === row.warehouseId)?.code}</span>
                  <span className="tabular font-medium">{formatUSD(row._sum.totalValue ?? 0)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:4]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[{ name: "method", label: t("method"), options: METHODS.map((m) => ({ value: m, label: tCosting(m) })) }]}
          />
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={Coins} title={filtered ? tc("noResults") : t("empty")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.sku"), "code")}
                {multi && <TableHead>{t("columns.warehouse")}</TableHead>}
                <TableHead>{t("method")}</TableHead>
                {sort(t("columns.qty"), "qtyOnHand", "text-right")}
                <TableHead className="text-right">{t("columns.avgCost")}</TableHead>
                {sort(t("columns.value"), "totalValue", "text-right")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link href={`/inventory/stock/${row.sku.id}`} className="font-mono font-medium text-primary hover:underline">
                      {row.sku.code}
                    </Link>
                    <span className="ml-2 text-muted-foreground">{row.sku.name}</span>
                  </TableCell>
                  {multi && <TableCell className="font-mono text-xs">{row.warehouse.code}</TableCell>}
                  <TableCell>
                    <Badge variant="outline">{tCosting(row.sku.costingMethod)}</Badge>
                  </TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(row.qtyOnHand.toString(), locale)}</TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatUnitCost(row.avgUnitCost)}</TableCell>
                  <TableCell className="tabular text-right font-medium">{formatUSD(row.totalValue)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={multi ? 3 : 2} className="font-medium">{tc("total")}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatQuantity((sums._sum.qtyOnHand ?? 0).toString(), locale)}</TableCell>
                <TableCell />
                <TableCell className="tabular text-right font-semibold">{formatUSD(sums._sum.totalValue ?? 0)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
