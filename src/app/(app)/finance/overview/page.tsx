import { Boxes, CalendarCheck, Handshake } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { TimeSeriesChart, type TimeSeriesPoint } from "@/app/(app)/analytics/_components/time-series-chart";
import { KpiCard } from "@/components/data/kpi-card";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { getDb } from "@/lib/db";
import { groupFinanceTrend, TREND_MONTHS, type TrendMonths } from "@/lib/finance/dashboard";
import { requirePermission } from "@/lib/rbac/guards";
import { getUnitScope } from "@/lib/unit-context";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("financeOverview") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Month labels in the reader's language (Tetum, which the runtime may lack, reads them in Portuguese). */
function monthFormatter(locale: string, style: "short" | "long") {
  const tag = Intl.DateTimeFormat.supportedLocalesOf(locale).length > 0 ? locale : locale === "tet" ? "pt" : "en";
  const f = new Intl.DateTimeFormat(tag, { month: style, year: style === "long" ? "numeric" : "2-digit", timeZone: "UTC" });
  return (month: string) => f.format(new Date(`${month}-01T00:00:00Z`));
}

/** The group's finance month by month: what the units owe each other and what their stock is worth. */
export default async function FinanceOverviewPage({ searchParams }: Props) {
  await requirePermission("valuation.view");
  const [raw, t, locale, scope] = await Promise.all([searchParams, getTranslations("finance.overview"), getLocale(), getUnitScope()]);
  const asked = Number(typeof raw.months === "string" ? raw.months : 12);
  const count: TrendMonths = (TREND_MONTHS as readonly number[]).includes(asked) ? (asked as TrendMonths) : 12;

  const [trend, allUnits] = await Promise.all([
    groupFinanceTrend(scope.ids, count),
    getDb().businessUnit.findMany({ orderBy: { code: "asc" }, select: { id: true } }),
  ]);
  // A unit keeps its colour whatever the unit filter shows: the colour follows the unit, not its place in the list.
  const colourOf = new Map(allUnits.map((u, i) => [u.id, i]));
  const short = monthFormatter(locale, "short");
  const long = monthFormatter(locale, "long");
  const last = trend.months.length - 1;
  const previous = trend.months[last - 1];

  const series = trend.units.map((u) => ({ key: u.code, label: u.code, color: colourOf.get(u.id) ?? 0 }));
  const point = (month: string, i: number, pick: "net" | "stock"): TimeSeriesPoint => {
    const values: Record<string, number> = {};
    for (const u of trend.units) {
      const v = trend.byUnit.get(u.id)?.[i]?.[pick];
      if (v !== null && v !== undefined) values[u.code] = v.toNumber();
    }
    return { day: month, label: long(month), tick: short(month), ...values };
  };
  const netData = trend.months.map((m, i) => point(m, i, "net"));
  const stockData = trend.months.map((m, i) => point(m, i, "stock"));

  const now = trend.units.map((u) => trend.byUnit.get(u.id)![last]!);
  const stockNow = now.reduce((s, m) => s + (m.stock?.toNumber() ?? 0), 0);
  const owed = now.reduce((s, m) => s + Math.max(0, m.net.toNumber()), 0);
  const owes = now.reduce((s, m) => s + Math.max(0, -m.net.toNumber()), 0);
  const closedLast = previous ? trend.units.filter((u) => trend.byUnit.get(u.id)![last - 1]!.closed).length : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <nav aria-label={t("range")} className="flex gap-1 rounded-lg border p-1">
            {TREND_MONTHS.map((n) => (
              <Link
                key={n}
                href={`/finance/overview?months=${n}`}
                aria-current={n === count ? "page" : undefined}
                className={cn("rounded-md px-3 py-1 text-sm", n === count ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
              >
                {t("months", { n })}
              </Link>
            ))}
          </nav>
        }
      />

      {trend.units.length === 0 ? (
        <EmptyState icon={Handshake} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiCard icon={Boxes} label={t("stockNow")} value={formatUSD(stockNow)} hint={t("stockNowHint")} accent="navy" />
            <KpiCard icon={Handshake} label={t("owedNow")} value={formatUSD(owed)} hint={t("owedNowHint", { owes: formatUSD(owes) })} accent="teal" />
            <KpiCard
              icon={CalendarCheck}
              label={t("closedLast", { month: previous ? long(previous) : "—" })}
              value={`${closedLast} / ${trend.units.length}`}
              hint={t("closedLastHint")}
              accent="amber"
              tone={closedLast < trend.units.length ? "warning" : undefined}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{t("netTitle")}</CardTitle>
              <CardDescription>{t("netHint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <TimeSeriesChart data={netData} series={series} kind="line" caption={t("netTitle")} dayColumn={t("month")} locale={locale} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("stockTitle")}</CardTitle>
              <CardDescription>{t("stockHint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <TimeSeriesChart data={stockData} series={series} kind="line" caption={t("stockTitle")} dayColumn={t("month")} locale={locale} dots />
            </CardContent>
          </Card>

          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b py-4">
              <CardTitle>{t("tableTitle")}</CardTitle>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("month")}</TableHead>
                    {trend.units.map((u) => (
                      <TableHead key={u.id} className="text-right" title={u.name}>
                        {u.code}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trend.months
                    .map((month, i) => ({ month, i }))
                    .reverse()
                    .map(({ month, i }) => (
                      <TableRow key={month}>
                        <TableCell className="whitespace-nowrap font-medium">{long(month)}</TableCell>
                        {trend.units.map((u) => {
                          const m = trend.byUnit.get(u.id)![i]!;
                          return (
                            <TableCell key={u.id} className="text-right">
                              <div className="tabular">{m.stock ? formatUSD(m.stock.toString()) : "—"}</div>
                              <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
                                {m.stock && !m.closed && <Badge variant="outline">{t("live")}</Badge>}
                                <span className="tabular" title={t("netShort")}>
                                  {t("netShort")} {formatUSD(m.net.toString())}
                                </span>
                              </div>
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
          </Card>
          <p className="text-xs text-muted-foreground">{t("footnote")}</p>
        </>
      )}
    </div>
  );
}
