import { Save, Layers, Info, TrendingUp } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { KPI_ACCENTS } from "@/components/data/kpi-card";
import { Pagination } from "@/components/data/pagination";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { SectionCard } from "@/components/layout/section-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getAbcReport } from "@/lib/analytics/abc";
import { parsePeriod } from "@/lib/analytics/period";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { formatQuantity } from "@/lib/format";
import { clampPage, listHref, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { cn } from "@/lib/utils";

import { AbcBadge } from "../_components/abc-badge";
import { pct } from "../_components/figures";
import { NoWarehouse } from "../_components/no-warehouse";
import { ParetoChart } from "../_components/pareto-chart";
import { PeriodPicker } from "../_components/period-picker";
import { saveAbcClassificationAction } from "./actions";

const BASE = "/analytics/abc";
const CONFIG: ListConfig = {
  sortKeys: ["rank"],
  defaultSort: "rank",
  filterKeys: ["from", "to", "class", "changed"],
  pageSizes: [50],
  defaultPageSize: 50,
};
const CLASSES = ["A", "B", "C"] as const;
/** One brand colour per class, on its summary tile. */
const CLASS_ACCENT = { A: "navy", B: "teal", C: "amber" } as const;
const isClass = (value: string | undefined): value is (typeof CLASSES)[number] => !!value && (CLASSES as readonly string[]).includes(value);

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("abcAnalysis") };
}

export default async function AbcPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("analytics.view");
  const raw = await searchParams;
  const [t, tAbc, tCommon, locale, scope] = await Promise.all([
    getTranslations("analytics.abc"),
    getTranslations("abc"),
    getTranslations("common"),
    getLocale(),
    getWarehouseScope(),
  ]);
  if (scope.ids.length === 0) return <NoWarehouse />;

  const parsed = parseListParams(raw, CONFIG);
  const period = parsePeriod({ from: parsed.filters.from, to: parsed.filters.to });
  const classFilter = isClass(parsed.filters.class) ? parsed.filters.class : undefined;
  const changedOnly = parsed.filters.changed === "1";
  const report = await getAbcReport(scope.ids, period);
  // The stored class is catalog-wide (computed from every warehouse), so only people who see them all may store it.
  const canSave = can(session.user.role, "masterdata.manage") && session.user.allWarehouses;
  // Unit cost and consumption value are valuation data: roles without the valuation permission see ranks, shares and classes only.
  const showMoney = can(session.user.role, "valuation.view");

  const rows = report.rows.filter((row) => (!classFilter || row.abc === classFilter) && (!changedOnly || row.currentClass !== row.abc));
  const params = { ...parsed, filters: { ...parsed.filters, from: period.fromKey, to: period.toKey }, page: clampPage(parsed.page, rows.length, parsed.pageSize) };
  const pageRows = rows.slice(pageWindow(params).skip, pageWindow(params).skip + parsed.pageSize);
  const totalValue = report.summary.A.value + report.summary.B.value + report.summary.C.value;
  const filtered = !!classFilter || changedOnly;
  const keep: Record<string, string> = { ...(classFilter ? { class: classFilter } : {}), ...(changedOnly ? { changed: "1" } : {}) };
  const classHref = (abc: (typeof CLASSES)[number]) => listHref(BASE, params, CONFIG, { page: null, filters: { class: abc } });

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description", { warehouse: scope.current?.name ?? t("allWarehouses") })}
        actions={
          canSave && (
            <form action={saveAbcClassificationAction} className="flex flex-col items-end gap-1">
              <input type="hidden" name="from" value={period.fromKey} />
              <input type="hidden" name="to" value={period.toKey} />
              {/* The banner is dark, so the button is the light secondary one. */}
              <Button type="submit" variant="secondary">
                <Save aria-hidden />
                {t("save.button")}
              </Button>
              <p className="max-w-64 text-right text-xs text-white/70">{t("save.scopeHint")}</p>
            </form>
          )
        }
      />

      <Notice searchParams={raw} />

      <PeriodPicker basePath={BASE} period={period} keep={keep} />

      <section aria-label={t("summary.label")} className="dash-stagger grid grid-cols-1 gap-4 md:grid-cols-3">
        {CLASSES.map((abc) => (
          <Card
            key={abc}
            className={cn(
              "dash-rise relative gap-3 overflow-hidden bg-gradient-to-br to-card py-5 transition hover:-translate-y-0.5 hover:shadow-md",
              KPI_ACCENTS[CLASS_ACCENT[abc]].tint,
            )}
          >
            <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", KPI_ACCENTS[CLASS_ACCENT[abc]].bar)} />
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-5">
              <CardTitle className="flex items-center gap-2 text-base">
                <span aria-hidden>
                  <AbcBadge abc={abc} />
                </span>
                <span>{tAbc(abc)}</span>
              </CardTitle>
              <Link href={classHref(abc)} className="text-sm font-medium text-primary hover:underline">
                {t("summary.show")}
              </Link>
            </CardHeader>
            <CardContent className="space-y-1 px-5">
              <p className="tabular text-3xl font-semibold tracking-tight">{pct(report.summary[abc].share, locale)}</p>
              <p className="text-sm text-muted-foreground">
                {t("summary.skus", { count: report.summary[abc].skus })}{showMoney ? ` · ${formatUSD(report.summary[abc].value)}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                {abc === "A" ? t("summary.rangeA", { a: report.thresholds.a }) : abc === "B" ? t("summary.rangeB", { a: report.thresholds.a, b: report.thresholds.b }) : t("summary.rangeC", { b: report.thresholds.b })}
              </p>
            </CardContent>
          </Card>
        ))}
      </section>

      <SectionCard title={t("pareto.title")} description={t("pareto.description")} icon={TrendingUp} index={4}>
        {totalValue > 0 ? (
          <ParetoChart
            points={report.rows.map((row) => ({ rank: row.rank, cumulative: row.cumulative, code: row.code }))}
            thresholds={report.thresholds}
            locale={locale}
            labels={{
              caption: t("pareto.caption"),
              a: t("pareto.lineA", { a: report.thresholds.a }),
              b: t("pareto.lineB", { b: report.thresholds.b }),
              rank: t("columns.rank"),
              cumulative: t("columns.cumulative"),
              sku: t("columns.sku"),
              xAxis: t("pareto.xAxis"),
            }}
          />
        ) : (
          <EmptyState icon={Layers} title={t("pareto.emptyTitle")} description={t("pareto.emptyDescription")} />
        )}
      </SectionCard>

      <form method="get" action={BASE} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        <input type="hidden" name="from" value={period.fromKey} />
        <input type="hidden" name="to" value={period.toKey} />
        <label className="grid min-w-44 gap-1 text-xs font-medium text-muted-foreground">
          {t("filters.class")}
          <NativeSelect name="class" defaultValue={classFilter ?? ""} className="text-foreground">
            <option value="">{t("filters.allClasses")}</option>
            {CLASSES.map((abc) => (
              <option key={abc} value={abc}>{tAbc(abc)}</option>
            ))}
          </NativeSelect>
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" name="changed" value="1" defaultChecked={changedOnly} className="size-4 accent-primary" />
          {t("filters.changed")}
        </label>
        <Button type="submit" variant="secondary">{tCommon("filter")}</Button>
        {filtered && (
          <Button asChild variant="ghost">
            <Link href={`${BASE}?from=${period.fromKey}&to=${period.toKey}`}>{tCommon("clearFilters")}</Link>
          </Button>
        )}
      </form>

      <Card className="gap-0 overflow-hidden py-0">
        {report.rows.length === 0 ? (
          <EmptyState icon={Layers} title={t("empty.title")} description={t("empty.description")} />
        ) : rows.length === 0 ? (
          <EmptyState icon={Layers} title={tCommon("noResults")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4 text-right">{t("columns.rank")}</TableHead>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead className="text-right">{t("columns.units")}</TableHead>
                {showMoney && <TableHead className="text-right">{t("columns.unitCost")}</TableHead>}
                {showMoney && <TableHead className="text-right">{t("columns.value")}</TableHead>}
                <TableHead className="text-right">{t("columns.share")}</TableHead>
                <TableHead className="text-right">{t("columns.cumulative")}</TableHead>
                <TableHead>{t("columns.computed")}</TableHead>
                <TableHead className="pr-4">{t("columns.stored")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="tabular pl-4 text-right text-muted-foreground">{formatQuantity(row.rank, locale)}</TableCell>
                  <TableCell>
                    <span className="font-mono font-medium">{row.code}</span>
                    <span className="ml-2 inline-block max-w-56 truncate align-bottom text-muted-foreground">{row.name}</span>
                  </TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(row.units, locale)}</TableCell>
                  {showMoney && <TableCell className="tabular text-right">{formatUnitCost(row.unitCost)}</TableCell>}
                  {showMoney && <TableCell className="tabular text-right font-medium">{formatUSD(row.value)}</TableCell>}
                  <TableCell className="tabular text-right">{pct(row.share, locale, 2)}</TableCell>
                  <TableCell className="tabular text-right">{pct(row.cumulative, locale, 1)}</TableCell>
                  <TableCell>
                    <AbcBadge abc={row.abc} />
                  </TableCell>
                  <TableCell className="pr-4">
                    {row.currentClass ? <AbcBadge abc={row.currentClass} /> : <span className="text-xs text-muted-foreground">{t("notClassified")}</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination total={rows.length} basePath={BASE} params={params} config={CONFIG} />
      </Card>

      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{t("thresholdsHint", { a: report.thresholds.a, b: report.thresholds.b })}</span>
      </p>
    </div>
  );
}
