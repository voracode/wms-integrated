import {
  AlertTriangle, ArrowLeftRight, ArrowRight, CalendarClock, ClipboardCheck, ClipboardList, ListChecks, PackageOpen, ShoppingCart, Undo2, Warehouse, Boxes, Coins,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";

import { KPI_ACCENTS, KpiCard } from "@/components/data/kpi-card";
import { PageHero } from "@/components/layout/page-hero";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SlaBadge, StatusBadge } from "@/components/ui/status-badge";
import { formatUSD } from "@/lib/currency";
import { UnitLogo } from "@/components/shell/unit-switcher";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPIRY_HORIZON_DAYS, getDashboardData, getUnitBreakdown, type DashboardAccess } from "@/lib/dashboard";
import { daysUntil, formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { formatQuantity } from "@/lib/format";
import { rise } from "@/lib/motion";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { ALL_UNITS, getUnitScope } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("dashboard") };
}

export default async function DashboardPage() {
  const session = await requirePermission("dashboard.view");
  const [t, tNav, tPriority, locale, scope, unitScope] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("nav"),
    getTranslations("priority"),
    getLocale(),
    getWarehouseScope(),
    getUnitScope(),
  ]);
  const role = session.user.role;

  if (scope.ids.length === 0) {
    return (
      <Card className="mx-auto mt-10 max-w-lg text-center">
        <CardHeader>
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
            <Warehouse className="size-6" aria-hidden />
          </span>
          <CardTitle>{t("noWarehouse.title")}</CardTitle>
          <CardDescription>{t("noWarehouse.description")}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const access: DashboardAccess = {
    stockValue: can(role, "valuation.view"),
    orders: can(role, "outbound.view"),
    inbound: can(role, "inbound.view"),
    expiry: can(role, "inventory.batches.view"),
    approvals: {
      counts: can(role, "inventory.count.approve"),
      transfers: can(role, "inventory.transfer.manage") && can(role, "inventory.count.approve"),
      requisitions: can(role, "inventory.replenishment.approve"),
      returns: can(role, "rma.decide"),
    },
  };

  const now = new Date();
  // Group mode: the units side by side, each with its own figures, over every warehouse the user can see (whichever
  // one is selected for the panels below).
  const groupMode = unitScope.selected === ALL_UNITS;
  const [data, units] = await Promise.all([
    getDashboardData(scope.ids, access, now),
    groupMode ? getUnitBreakdown(scope.available.map((w) => w.id), access, now) : Promise.resolve([]),
  ]);
  const sum = (pick: (row: (typeof units)[number]) => string | number | null) => units.reduce((s, row) => s + Number(pick(row) ?? 0), 0);
  const firstName = (session.user.name ?? "").split(/\s+/)[0] ?? "";
  const where = scope.current?.name ?? t("allWarehousesLabel");

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero size="lg" title={t("greeting", { name: firstName })} description={t("subtitle", { warehouse: where, date: formatDate(now, locale, "long") })} />

      <section aria-label={t("kpis.label")} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          rich
          icon={Boxes}
          index={1}
          accent="navy"
          label={t("kpis.unitsAvailable")}
          value={formatQuantity(data.stock.unitsAvailable, locale)}
          hint={t("kpis.unitsHint", { reserved: formatQuantity(data.stock.unitsReserved, locale) })}
        />
        {data.stock.value !== null && (
          <KpiCard rich icon={Coins} index={2} accent="teal" label={t("kpis.stockValue")} value={formatUSD(data.stock.value)} hint={t("kpis.valueHint")} />
        )}
        {data.orders && (
          <KpiCard
            rich
            icon={ShoppingCart}
            index={3}
            accent="amber"
            label={t("kpis.ordersInQueue")}
            value={formatQuantity(data.orders.open, locale)}
            tone={data.orders.breached > 0 ? "danger" : data.orders.atRisk > 0 ? "warning" : undefined}
            hint={t("kpis.queueHint", { breached: data.orders.breached, atRisk: data.orders.atRisk })}
          />
        )}
        {data.inbound && (
          <KpiCard
            rich
            icon={PackageOpen}
            index={4}
            accent="teal"
            label={t("kpis.inboundPending")}
            value={formatQuantity(data.inbound.openPurchaseOrders, locale)}
            hint={t("kpis.inboundHint", { qc: data.inbound.awaitingQc, putaway: data.inbound.putawayPending })}
          />
        )}
      </section>

      {units.length > 1 && (
        <Card style={rise(5)} className="dash-rise min-w-0 gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("units.title")}</CardTitle>
            <CardDescription>{t("units.description")}</CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("units.unit")}</TableHead>
                {access.stockValue && <TableHead className="text-right">{t("kpis.stockValue")}</TableHead>}
                {access.orders && <TableHead className="text-right">{t("kpis.ordersInQueue")}</TableHead>}
                {access.inbound && <TableHead className="text-right">{t("kpis.inboundPending")}</TableHead>}
                {access.stockValue && <TableHead className="text-right">{t("units.inTransitOut")}</TableHead>}
                {access.stockValue && <TableHead className="text-right">{t("units.interUnitSales")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {units.map((row) => (
                <TableRow key={row.unit.id}>
                  <TableCell>
                    <span className="flex items-center gap-2.5">
                      <UnitLogo unit={row.unit} className="size-6 max-w-none" />
                      <span className="font-mono text-sm font-medium">{row.unit.code}</span>
                      <span className="truncate text-sm text-muted-foreground">{row.unit.name}</span>
                    </span>
                  </TableCell>
                  {access.stockValue && <TableCell className="tabular text-right">{formatUSD(row.stockValue ?? 0)}</TableCell>}
                  {access.orders && <TableCell className="tabular text-right">{formatQuantity(row.openOrders ?? 0, locale)}</TableCell>}
                  {access.inbound && <TableCell className="tabular text-right">{formatQuantity(row.openPurchaseOrders ?? 0, locale)}</TableCell>}
                  {access.stockValue && <TableCell className="tabular text-right">{formatUSD(row.inTransitOut ?? 0)}</TableCell>}
                  {access.stockValue && <TableCell className="tabular text-right text-muted-foreground">{formatUSD(row.interUnitSales ?? 0)}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="font-medium">{t("units.group")}</TableCell>
                {access.stockValue && <TableCell className="tabular text-right font-medium">{formatUSD(sum((r) => r.stockValue))}</TableCell>}
                {access.orders && <TableCell className="tabular text-right font-medium">{formatQuantity(sum((r) => r.openOrders), locale)}</TableCell>}
                {access.inbound && <TableCell className="tabular text-right font-medium">{formatQuantity(sum((r) => r.openPurchaseOrders), locale)}</TableCell>}
                {access.stockValue && <TableCell className="tabular text-right font-medium">{formatUSD(sum((r) => r.inTransitOut))}</TableCell>}
                {access.stockValue && <TableCell className="text-right text-xs text-muted-foreground">{t("units.eliminated")}</TableCell>}
              </TableRow>
            </TableFooter>
          </Table>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {data.orders && (
          <Panel
            title={t("panels.urgentOrders")}
            icon={AlertTriangle}
            href="/outbound/orders"
            linkLabel={tNav("salesOrders")}
            empty={data.orders.urgent.length === 0 ? t("panels.urgentEmpty") : undefined}
            className="lg:col-span-2"
            index={5}
          >
            <ul className="space-y-1">
              {data.orders.urgent.map((order) => (
                <li key={order.id}>
                  {/* The left edge shows how late the order is at a glance: red overdue, amber urgent or high, teal otherwise. */}
                  <Link
                    href={`/outbound/orders/${order.id}`}
                    className={cn(
                      "flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border-l-[3px] px-3 py-2.5 transition-colors hover:bg-muted/70 sm:flex-nowrap",
                      order.slaDueAt.getTime() < now.getTime()
                        ? "border-l-destructive"
                        : order.priority === "URGENT" || order.priority === "HIGH"
                          ? "border-l-brand-amber"
                          : "border-l-brand-teal",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="tabular font-mono text-sm font-medium">{order.orderNumber}</span>
                        {(order.priority === "URGENT" || order.priority === "HIGH") && (
                          <Badge variant="outline" className={cn("px-1.5 py-0 text-[11px]", TONE_CLASSES[order.priority === "URGENT" ? "danger" : "warning"])}>
                            {tPriority(order.priority)}
                          </Badge>
                        )}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {order.customerName} · {order.channelName} · {t("lines", { count: order.lineCount })}
                      </p>
                    </div>
                    <StatusBadge status={order.status} />
                    <SlaBadge dueAt={order.slaDueAt} now={now} className="min-w-32 justify-center" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        {data.expiry && (
          <Panel
            title={t("panels.expiring")}
            icon={CalendarClock}
            href="/inventory/batches"
            linkLabel={tNav("batchesExpiry")}
            empty={data.expiry.items.length === 0 ? t("panels.expiringEmpty", { days: EXPIRY_HORIZON_DAYS }) : undefined}
            index={6}
          >
            <ul className="space-y-1">
              {data.expiry.items.map((batch) => {
                const days = daysUntil(batch.expiryDate, now);
                const tone: Tone = days < 0 ? "danger" : days <= 7 ? "danger" : "warning";
                // Time left of the alert window: a short bar means the batch is close to its date.
                const left = Math.min(100, Math.max(6, (days / EXPIRY_HORIZON_DAYS) * 100));
                return (
                  <li key={batch.batchId} className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-muted/70">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        <span className="tabular font-mono">{batch.skuCode}</span>
                        <span className="text-muted-foreground"> · {batch.skuName}</span>
                      </p>
                      <p className="text-xs text-muted-foreground tabular">
                        {t("batchLine", { batch: batch.batchNo, qty: formatQuantity(batch.quantity, locale), date: formatDateOnlyDisplay(batch.expiryDate, locale) })}
                      </p>
                      <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                        <div className={cn("h-full rounded-full", tone === "danger" ? "bg-destructive" : "bg-brand-amber")} style={{ width: `${left}%` }} />
                      </div>
                    </div>
                    <Badge variant="outline" className={cn("whitespace-nowrap", TONE_CLASSES[tone])}>
                      {days < 0 ? t("expired") : t("expiresIn", { days })}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}

        {data.approvals && (
          <Panel title={t("panels.approvals")} icon={ClipboardCheck} index={7} empty={sumValues(data.approvals) === 0 ? t("panels.approvalsEmpty") : undefined}>
            {/* One tile per kind of approval, each in a brand colour, with the count as the main figure. */}
            <ul className="grid grid-cols-2 gap-3">
              {(
                [
                  ["counts", "/inventory/cycle-counts", ListChecks, "navy"],
                  ["transfers", "/inventory/transfers", ArrowLeftRight, "teal"],
                  ["requisitions", "/inventory/replenishment", ClipboardList, "amber"],
                  ["returns", "/returns", Undo2, "navy"],
                ] as const
              )
                .filter(([key]) => data.approvals![key] > 0)
                .map(([key, href, Icon, accent]) => (
                  <li key={key}>
                    <Link
                      href={href}
                      className={cn(
                        "group relative flex h-full flex-col gap-3 overflow-hidden rounded-xl border bg-gradient-to-br to-card p-4 transition hover:-translate-y-0.5 hover:shadow-md",
                        KPI_ACCENTS[accent].tint,
                      )}
                    >
                      <span className="flex items-center justify-between">
                        <span className={cn("grid size-8 place-items-center rounded-lg", KPI_ACCENTS[accent].chip)}>
                          <Icon className="size-4" aria-hidden />
                        </span>
                        <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
                      </span>
                      <span className="tabular text-3xl leading-none font-semibold tracking-tight">{data.approvals![key]}</span>
                      <span className="text-sm text-muted-foreground">{t(`approvalItems.${key}`)}</span>
                    </Link>
                  </li>
                ))}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}

const sumValues = (record: Record<string, number>) => Object.values(record).reduce((a, b) => a + b, 0);

function Panel({
  title, icon: Icon, href, linkLabel, empty, className, index, children,
}: {
  title: string; icon: LucideIcon; href?: string; linkLabel?: string; empty?: string; className?: string; index: number; children: ReactNode;
}) {
  return (
    // min-w-0: a grid item may not shrink below its content by default, and one wide row would then stretch the column past a phone's width.
    <Card style={rise(index)} className={cn("dash-rise min-w-0 gap-3 py-4 transition-shadow hover:shadow-md", className)}>
      <CardHeader className="flex flex-row items-center justify-between gap-2 px-5">
        <CardTitle className="flex items-center gap-2.5 text-base">
          <span className="grid size-8 place-items-center rounded-lg bg-brand-teal/12 text-brand-teal">
            <Icon className="size-4" aria-hidden />
          </span>
          {title}
        </CardTitle>
        {href && linkLabel && (
          <Link href={href} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            {linkLabel}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </CardHeader>
      <CardContent className="px-4">
        {empty ? <p className="px-1 py-6 text-center text-sm text-muted-foreground">{empty}</p> : children}
      </CardContent>
    </Card>
  );
}
