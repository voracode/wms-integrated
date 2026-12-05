import { AlertTriangle, ArrowRight, CalendarClock, ClipboardCheck, PackageOpen, ShoppingCart, Warehouse, Boxes, Coins, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SlaBadge, StatusBadge } from "@/components/ui/status-badge";
import { formatUSD } from "@/lib/currency";
import { EXPIRY_HORIZON_DAYS, getDashboardData, type DashboardAccess } from "@/lib/dashboard";
import { daysUntil, formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("dashboard") };
}

export default async function DashboardPage() {
  const session = await requirePermission("dashboard.view");
  const [t, tNav, tPriority, locale, scope] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("nav"),
    getTranslations("priority"),
    getLocale(),
    getWarehouseScope(),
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
  const data = await getDashboardData(scope.ids, access, now);
  const firstName = (session.user.name ?? "").split(/\s+/)[0] ?? "";
  const where = scope.current?.name ?? t("allWarehousesLabel");

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="space-y-1">
        {/* The logo's navy → teal → amber sweep, as a small signature under the greeting. */}
        <span aria-hidden className="mb-2 block h-1 w-14 rounded-full bg-gradient-to-r from-brand-navy via-brand-teal to-brand-amber" />
        <h1 className="text-2xl font-semibold tracking-tight">{t("greeting", { name: firstName })}</h1>
        <p className="text-sm text-muted-foreground">{t("subtitle", { warehouse: where, date: formatDate(now, locale, "long") })}</p>
      </header>

      <section aria-label={t("kpis.label")} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          icon={Boxes}
          accent="navy"
          label={t("kpis.unitsAvailable")}
          value={formatQuantity(data.stock.unitsAvailable, locale)}
          hint={t("kpis.unitsHint", { reserved: formatQuantity(data.stock.unitsReserved, locale) })}
        />
        {data.stock.value !== null && (
          <Kpi icon={Coins} accent="teal" label={t("kpis.stockValue")} value={formatUSD(data.stock.value)} hint={t("kpis.valueHint")} />
        )}
        {data.orders && (
          <Kpi
            icon={ShoppingCart}
            accent="amber"
            label={t("kpis.ordersInQueue")}
            value={formatQuantity(data.orders.open, locale)}
            tone={data.orders.breached > 0 ? "danger" : data.orders.atRisk > 0 ? "warning" : undefined}
            hint={t("kpis.queueHint", { breached: data.orders.breached, atRisk: data.orders.atRisk })}
          />
        )}
        {data.inbound && (
          <Kpi
            icon={PackageOpen}
            accent="teal"
            label={t("kpis.inboundPending")}
            value={formatQuantity(data.inbound.openPurchaseOrders, locale)}
            hint={t("kpis.inboundHint", { qc: data.inbound.awaitingQc, putaway: data.inbound.putawayPending })}
          />
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.orders && (
          <Panel
            title={t("panels.urgentOrders")}
            icon={AlertTriangle}
            href="/outbound/orders"
            linkLabel={tNav("salesOrders")}
            empty={data.orders.urgent.length === 0 ? t("panels.urgentEmpty") : undefined}
            className="lg:col-span-2"
          >
            <ul className="divide-y">
              {data.orders.urgent.map((order) => (
                <li key={order.id}>
                  <Link
                    href={`/outbound/orders/${order.id}`}
                    className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1.5 px-1 py-2.5 hover:bg-muted/60 sm:flex-nowrap"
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
          >
            <ul className="divide-y">
              {data.expiry.items.map((batch) => {
                const days = daysUntil(batch.expiryDate, now);
                const tone: Tone = days < 0 ? "danger" : days <= 7 ? "danger" : "warning";
                return (
                  <li key={batch.batchId} className="flex min-h-14 items-center gap-3 px-1 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        <span className="tabular font-mono">{batch.skuCode}</span>
                        <span className="text-muted-foreground"> · {batch.skuName}</span>
                      </p>
                      <p className="text-xs text-muted-foreground tabular">
                        {t("batchLine", { batch: batch.batchNo, qty: formatQuantity(batch.quantity, locale), date: formatDateOnlyDisplay(batch.expiryDate, locale) })}
                      </p>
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
          <Panel title={t("panels.approvals")} icon={ClipboardCheck} empty={sumValues(data.approvals) === 0 ? t("panels.approvalsEmpty") : undefined}>
            <ul className="divide-y">
              {(
                [
                  ["counts", "/inventory/cycle-counts"],
                  ["transfers", "/inventory/transfers"],
                  ["requisitions", "/inventory/replenishment"],
                  ["returns", "/returns"],
                ] as const
              )
                .filter(([key]) => data.approvals![key] > 0)
                .map(([key, href]) => (
                  <li key={key}>
                    <Link href={href} className="flex min-h-12 items-center justify-between gap-3 px-1 py-2.5 hover:bg-muted/60">
                      <span className="text-sm">{t(`approvalItems.${key}`)}</span>
                      <span className="flex items-center gap-2">
                        <Badge className="tabular">{data.approvals![key]}</Badge>
                        <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                      </span>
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

/** The logo's three colours, used to tell the KPI tiles apart at a glance. */
const ACCENTS = {
  navy: { bar: "bg-brand-navy", chip: "bg-brand-navy/10 text-brand-navy" },
  teal: { bar: "bg-brand-teal", chip: "bg-brand-teal/12 text-brand-teal" },
  amber: { bar: "bg-brand-amber", chip: "bg-brand-amber/15 text-warning" },
} as const;

function Kpi({
  icon: Icon, label, value, hint, tone, accent,
}: { icon: LucideIcon; label: string; value: string; hint?: string; tone?: Tone; accent: keyof typeof ACCENTS }) {
  const colours = ACCENTS[accent];
  return (
    <Card className="relative gap-3 overflow-hidden py-5">
      {/* A warning or breach recolours the tile; otherwise it keeps its brand colour. */}
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : colours.bar)} />
      <CardHeader className="flex-row items-center justify-between gap-2 px-5">
        <CardDescription className="text-sm font-medium">{label}</CardDescription>
        <span className={cn("grid size-9 place-items-center rounded-lg", tone ? TONE_CLASSES[tone] : colours.chip)}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </CardHeader>
      <CardContent className="space-y-1 px-5">
        <p className="tabular text-3xl font-semibold tracking-tight">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function Panel({
  title, icon: Icon, href, linkLabel, empty, className, children,
}: {
  title: string; icon: LucideIcon; href?: string; linkLabel?: string; empty?: string; className?: string; children: ReactNode;
}) {
  return (
    <Card className={cn("gap-2 py-4", className)}>
      <CardHeader className="flex-row items-center justify-between gap-2 px-5">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="size-4 text-brand-teal" aria-hidden />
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
