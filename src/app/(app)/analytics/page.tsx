import {
  AlertTriangle, BarChart3, ClipboardCheck, Clock, Coins, Gauge, Inbox, Percent, ShoppingCart, PackageCheck, PackageOpen, Timer, Truck, Undo2, CalendarClock, Repeat,
} from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAnalyticsOverview } from "@/lib/analytics/overview";
import { parsePeriod } from "@/lib/analytics/period";
import { formatUSD } from "@/lib/currency";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { BarList } from "./_components/bar-list";
import { dayLabel, dayTick } from "./_components/day";
import { figure, pct, signedPct } from "./_components/figures";
import { Metric, MetricSection } from "./_components/metric";
import { NoWarehouse } from "./_components/no-warehouse";
import { PeriodPicker } from "./_components/period-picker";
import { TimeSeriesChart, type TimeSeriesPoint } from "./_components/time-series-chart";

const BASE = "/analytics";

type RawSearchParams = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("analyticsOverview") };
}

export default async function AnalyticsOverviewPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("analytics.view");
  const raw = await searchParams;
  const [t, locale, scope] = await Promise.all([getTranslations("analytics"), getLocale(), getWarehouseScope()]);
  if (scope.ids.length === 0) return <NoWarehouse />;

  const period = parsePeriod({ from: first(raw.from), to: first(raw.to) });
  const data = await getAnalyticsOverview(scope.ids, period, { finance: can(session.user.role, "valuation.view") });
  const { orders, inbound, accuracy, returns, finance } = data;

  const noShipments = t("hints.noShipments");
  const nothingHappened =
    orders.created === 0 && orders.shipped === 0 && orders.cancelled === 0 && inbound.receipts === 0 && accuracy.countedLines === 0 && returns.requested === 0;

  const change = (value: number | null, previous: number): string | undefined =>
    value === null
      ? previous === 0 ? t("hints.noBaseline") : undefined
      : t("hints.vsPrevious", { change: signedPct(value, locale), previous: formatQuantity(previous, locale) });
  const hours = (value: number | null) => (value === null ? null : t("hoursValue", { value: figure(value, locale, 1) ?? "" }));

  const daily: TimeSeriesPoint[] = orders.daily.map((point) => ({
    day: point.day,
    label: dayLabel(point.day, locale),
    tick: dayTick(point.day, locale),
    created: point.created,
    shipped: point.shipped,
  }));

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title={t("title")} description={t("description", { warehouse: scope.current?.name ?? t("allWarehouses") })} className="mb-0" />

      <PeriodPicker basePath={BASE} period={period} />

      <MetricSection title={t("sections.orders")}>
        <Metric
          icon={ShoppingCart}
          accent="navy"
          label={t("tiles.created")}
          value={formatQuantity(orders.created, locale)}
          hint={change(orders.createdChange, orders.previousCreated)}
          empty=""
        />
        <Metric
          icon={PackageCheck}
          accent="teal"
          label={t("tiles.shipped")}
          value={formatQuantity(orders.shipped, locale)}
          hint={change(orders.shippedChange, orders.previousShipped)}
          empty=""
        />
        <Metric icon={Clock} accent="teal" label={t("tiles.onTime")} value={pct(orders.onTimePercent, locale)} hint={t("hints.onTime")} empty={noShipments} />
        <Metric icon={Gauge} accent="amber" label={t("tiles.fillRate")} value={pct(orders.fillRatePercent, locale)} hint={t("hints.fillRate")} empty={noShipments} />
        <Metric icon={Timer} accent="navy" label={t("tiles.avgCycle")} value={hours(orders.avgCycleHours)} hint={t("hints.cycle")} empty={noShipments} />
        <Metric icon={Timer} accent="navy" label={t("tiles.medianCycle")} value={hours(orders.medianCycleHours)} hint={t("hints.cycle")} empty={noShipments} />
        <Metric
          icon={AlertTriangle}
          accent="amber"
          tone={orders.backlog.breached > 0 ? "danger" : undefined}
          label={t("tiles.backlog")}
          value={formatQuantity(orders.backlog.open, locale)}
          hint={t("hints.backlog", { breached: orders.backlog.breached })}
          empty=""
        />
      </MetricSection>

      <MetricSection title={t("sections.inbound")}>
        <Metric icon={Inbox} accent="teal" label={t("tiles.receipts")} value={formatQuantity(inbound.receipts, locale)} hint={t("hints.receipts")} empty="" />
        <Metric icon={PackageOpen} accent="teal" label={t("tiles.unitsReceived")} value={formatQuantity(inbound.units, locale)} hint={t("hints.unitsReceived")} empty="" />
        <Metric icon={Truck} accent="navy" label={t("tiles.supplierOnTime")} value={pct(inbound.onTimePercent, locale)} hint={t("hints.supplierOnTime")} empty={t("hints.supplierOnTimeEmpty")} />
        <Metric icon={Percent} accent="amber" label={t("tiles.rejectRate")} value={pct(inbound.rejectPercent, locale)} hint={t("hints.rejectRate")} empty={t("hints.rejectRateEmpty")} />
      </MetricSection>

      <MetricSection title={t("sections.inventory")}>
        <Metric
          icon={ClipboardCheck}
          accent="navy"
          label={t("tiles.accuracy")}
          value={pct(accuracy.accuracyPercent, locale)}
          hint={t("hints.accuracy", { exact: formatQuantity(accuracy.exactLines, locale), counted: formatQuantity(accuracy.countedLines, locale) })}
          empty={t("hints.accuracyEmpty")}
        />
        <Metric
          icon={Undo2}
          accent="amber"
          label={t("tiles.returnRate")}
          value={pct(returns.ratePercent, locale)}
          hint={t("hints.returnRate", { count: returns.requested })}
          empty={t("hints.returnRateEmpty")}
        />
      </MetricSection>

      {finance && (
        <MetricSection title={t("sections.finance")}>
          <Metric icon={Coins} accent="teal" label={t("tiles.stockValue")} value={formatUSD(finance.stockValue)} hint={t("hints.stockValue")} empty="" />
          <Metric icon={BarChart3} accent="navy" label={t("tiles.cogs")} value={formatUSD(finance.cogs)} hint={t("hints.cogs")} empty="" />
          <Metric
            icon={Repeat}
            accent="teal"
            label={t("tiles.turnover")}
            value={finance.annualisedTurnover === null ? null : t("timesValue", { value: figure(finance.annualisedTurnover, locale, 2) ?? "" })}
            hint={t("hints.turnover")}
            empty={t("hints.turnoverEmpty")}
          />
          <Metric
            icon={CalendarClock}
            accent="amber"
            label={t("tiles.daysOfSupply")}
            value={finance.daysOfSupply === null ? null : t("daysValue", { value: figure(finance.daysOfSupply, locale, 1) ?? "" })}
            hint={t("hints.daysOfSupply")}
            empty={t("hints.daysOfSupplyEmpty")}
          />
        </MetricSection>
      )}

      {nothingHappened ? (
        <Card className="gap-0 py-0">
          <EmptyState icon={BarChart3} title={t("empty.title")} description={t("empty.description")} />
        </Card>
      ) : (
        <>
          <Card className="gap-3 py-5">
            <CardHeader className="px-5">
              <CardTitle className="text-base">{t("charts.daily")}</CardTitle>
              <CardDescription>{t("charts.dailyHint")}</CardDescription>
            </CardHeader>
            <CardContent className="px-5">
              <TimeSeriesChart
                data={daily}
                kind="line"
                series={[
                  { key: "created", label: t("charts.created"), color: 0 },
                  { key: "shipped", label: t("charts.shipped"), color: 1, dashed: true },
                ]}
                caption={t("charts.dailyCaption")}
                dayColumn={t("charts.day")}
                locale={locale}
                integer
              />
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="gap-3 py-5">
              <CardHeader className="px-5">
                <CardTitle className="text-base">{t("charts.channels")}</CardTitle>
                <CardDescription>{t("charts.channelsHint")}</CardDescription>
              </CardHeader>
              <CardContent className="px-5">
                {orders.byChannel.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">{t("charts.channelsEmpty")}</p>
                ) : (
                  <BarList
                    label={t("charts.channels")}
                    items={orders.byChannel.map((channel) => ({
                      key: channel.code,
                      primary: channel.name,
                      secondary: <span className="font-mono text-xs">{channel.code}</span>,
                      value: channel.orders,
                      valueText: t("ordersCount", { count: channel.orders }),
                    }))}
                  />
                )}
              </CardContent>
            </Card>

            <Card className="gap-3 py-5">
              <CardHeader className="px-5">
                <CardTitle className="text-base">{t("charts.topSkus")}</CardTitle>
                <CardDescription>{t("charts.topSkusHint")}</CardDescription>
              </CardHeader>
              <CardContent className="px-5">
                {data.topSkus.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">{t("charts.topSkusEmpty")}</p>
                ) : (
                  <BarList
                    label={t("charts.topSkus")}
                    items={data.topSkus.map((sku) => ({
                      key: sku.skuId,
                      primary: <span className="tabular font-mono font-medium">{sku.code}</span>,
                      secondary: sku.name,
                      value: sku.units,
                      valueText: t("unitsCount", { count: sku.units }),
                    }))}
                  />
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
