import { ClipboardList, Footprints, Hourglass, Layers, PackageSearch, Plus, RefreshCw, Timer, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { KpiCard } from "@/components/data/kpi-card";
import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OPEN_ORDER_STATUSES } from "@/lib/dashboard";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";
import { unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { SalesOrderStatus, type OrderPriority, type Prisma } from "@/generated/prisma/client";

import { PriorityBadge } from "../_components/priority-badge";
import { SlaIndicator } from "../_components/sla-indicator";
import { getAtRiskMinutes, isSlaState, slaDeadlineFilter } from "../_lib/sla";
import { allocateWaitingOrdersAction } from "./actions";

const BASE = "/outbound/orders";
const CONFIG: ListConfig = {
  sortKeys: ["orderNumber", "slaDueAt", "priority", "status", "orderedAt", "customerName"],
  defaultSort: "slaDueAt",
  defaultDir: "asc",
  filterKeys: ["status", "priority", "channel", "sla"],
};
const PRIORITIES: OrderPriority[] = ["URGENT", "HIGH", "NORMAL", "LOW"];
const WAITING: SalesOrderStatus[] = ["PENDING", "PARTIALLY_ALLOCATED", "BACKORDER"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.order"))("queueTitle") };
}

export default async function OrdersQueuePage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("outbound.view");
  const raw = await searchParams;
  const [t, tSla, tc, tStatus, tPriority, locale, scope, atRiskMinutes] = await Promise.all([
    getTranslations("outbound.order"),
    getTranslations("outbound.sla"),
    getTranslations("common"),
    getTranslations("status"),
    getTranslations("priority"),
    getLocale(),
    getWarehouseScope(),
    getAtRiskMinutes(),
  ]);
  const role = session.user.role;
  const canManage = can(role, "outbound.manage");
  const canPick = can(role, "outbound.pick");

  const now = new Date();
  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const db = getDb();

  // No status filter = the open queue; "all" lifts every restriction (shipped, delivered and cancelled orders included).
  const statusFilter = filters.status ?? "";
  const specificStatus = (Object.values(SalesOrderStatus) as string[]).includes(statusFilter) ? (statusFilter as SalesOrderStatus) : undefined;
  const slaFilter = isSlaState(filters.sla) ? filters.sla : undefined;
  const priorityFilter = (PRIORITIES as string[]).includes(filters.priority ?? "") ? (filters.priority as OrderPriority) : undefined;
  const statusWhere: Prisma.SalesOrderWhereInput =
    specificStatus && !(slaFilter && !OPEN_ORDER_STATUSES.includes(specificStatus))
      ? { status: specificStatus }
      : statusFilter === "all" && !slaFilter
        ? {}
        : { status: { in: OPEN_ORDER_STATUSES } };

  const inScope: Prisma.SalesOrderWhereInput = { warehouseId: { in: scope.ids } };
  const where: Prisma.SalesOrderWhereInput = {
    AND: [
      inScope,
      statusWhere,
      ...(q ? [{ OR: [{ orderNumber: like }, { externalOrderId: like }, { customerName: like }] }] : []),
      ...(priorityFilter ? [{ priority: priorityFilter }] : []),
      ...(isUuid(filters.channel) ? [{ salesChannelId: filters.channel }] : []),
      ...(slaFilter ? [{ slaDueAt: slaDeadlineFilter(slaFilter, now, atRiskMinutes) }] : []),
    ],
  };

  const open: Prisma.SalesOrderWhereInput = { ...inScope, status: { in: OPEN_ORDER_STATUSES } };
  const [total, openCount, breachedCount, atRiskCount, waitingCount, pickingCount, channels] = await Promise.all([
    db.salesOrder.count({ where }),
    db.salesOrder.count({ where: open }),
    db.salesOrder.count({ where: { ...open, slaDueAt: slaDeadlineFilter("BREACHED", now, atRiskMinutes) } }),
    db.salesOrder.count({ where: { ...open, slaDueAt: slaDeadlineFilter("AT_RISK", now, atRiskMinutes) } }),
    db.salesOrder.count({ where: { ...inScope, status: { in: WAITING } } }),
    db.salesOrder.count({ where: { ...inScope, status: "PICKING" } }),
    db.salesChannel.findMany({ where: await unitWhere(), orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const orders = await db.salesOrder.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { orderNumber: "asc" }],
    ...pageWindow(params),
    include: {
      salesChannel: { select: { name: true } },
      warehouse: { select: { code: true } },
      lines: { select: { qtyOrdered: true, qtyCancelled: true } },
    },
  });

  const sort = (label: string, field: string, className?: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />;
  const filtered = !!q || Object.keys(filters).length > 0;
  const multi = scope.ids.length > 1;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero
        title={t("queueTitle")}
        description={t("queueDescription")}
        actions={
          <>
            {/* The banner is dark, so its buttons are the light secondary ones. */}
            {canPick && (
              <Button asChild variant="secondary">
                <Link href="/outbound/picking">
                  <Layers aria-hidden />
                  {t("goToWaves")}
                </Link>
              </Button>
            )}
            {canManage && (
              <form action={allocateWaitingOrdersAction}>
                <Button type="submit" variant="secondary">
                  <RefreshCw aria-hidden />
                  {t("reserveWaiting")}
                </Button>
              </form>
            )}
            {canManage && (
              <Button asChild variant="secondary">
                <Link href={`${BASE}/new`}>
                  <Plus aria-hidden />
                  {t("new")}
                </Link>
              </Button>
            )}
          </>
        }
      />
      <Notice searchParams={raw} />

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard rich icon={ClipboardList} label={t("kpis.open")} value={formatQuantity(openCount, locale)} hint={t("kpis.openHint")} />
        <KpiCard rich icon={Timer} label={t("kpis.atRisk")} value={formatQuantity(atRiskCount, locale)} hint={t("kpis.atRiskHint", { minutes: atRiskMinutes })} tone={atRiskCount > 0 ? "warning" : undefined} accent="amber" />
        <KpiCard rich icon={TriangleAlert} label={t("kpis.breached")} value={formatQuantity(breachedCount, locale)} hint={t("kpis.breachedHint")} tone={breachedCount > 0 ? "danger" : undefined} />
        <KpiCard rich icon={Hourglass} label={t("kpis.waiting")} value={formatQuantity(waitingCount, locale)} hint={t("kpis.waitingHint")} accent="amber" />
        <KpiCard rich icon={Footprints} label={t("kpis.picking")} value={formatQuantity(pickingCount, locale)} hint={t("kpis.pickingHint")} accent="teal" />
      </section>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:6]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              {
                name: "status",
                label: t("filters.statusOpen"),
                options: [{ value: "all", label: t("filters.statusAll") }, ...Object.values(SalesOrderStatus).map((s) => ({ value: s, label: tStatus(s) }))],
              },
              { name: "priority", label: t("filters.priority"), options: PRIORITIES.map((p) => ({ value: p, label: tPriority(p) })) },
              { name: "channel", label: t("filters.channel"), options: channels.map((c) => ({ value: c.id, label: c.name })) },
              {
                name: "sla",
                label: t("filters.sla"),
                options: [
                  { value: "OK", label: tSla("ok") },
                  { value: "AT_RISK", label: tSla("atRisk") },
                  { value: "BREACHED", label: tSla("breached") },
                ],
              },
            ]}
          />
        </div>

        {orders.length === 0 ? (
          <EmptyState icon={PackageSearch} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.order"), "orderNumber")}
                {sort(t("columns.sla"), "slaDueAt")}
                {sort(t("columns.priority"), "priority")}
                <TableHead>{t("columns.channel")}</TableHead>
                {sort(t("columns.customer"), "customerName")}
                <TableHead className="text-right">{t("columns.lines")}</TableHead>
                <TableHead className="text-right">{t("columns.units")}</TableHead>
                {sort(tc("status"), "status")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => {
                const units = order.lines.reduce((sum, l) => sum + l.qtyOrdered.sub(l.qtyCancelled).toNumber(), 0);
                return (
                  <TableRow key={order.id}>
                    <TableCell>
                      <Link href={`${BASE}/${order.id}`} className="font-mono font-medium text-primary hover:underline">
                        {order.orderNumber}
                      </Link>
                      <p className="font-mono text-xs text-muted-foreground">
                        {order.externalOrderId}
                        {multi && ` · ${order.warehouse.code}`}
                      </p>
                    </TableCell>
                    <TableCell>
                      <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={order.status} shippedAt={order.shippedAt} />
                      <p className="mt-0.5 text-xs text-muted-foreground">{t("dueAt", { date: formatDateTime(order.slaDueAt, locale) })}</p>
                    </TableCell>
                    <TableCell>
                      <PriorityBadge priority={order.priority} />
                    </TableCell>
                    <TableCell className="text-sm">{order.salesChannel.name}</TableCell>
                    <TableCell className="max-w-56 truncate text-sm">{order.customerName}</TableCell>
                    <TableCell className="tabular text-right">{order.lines.length}</TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(units, locale)}</TableCell>
                    <TableCell>
                      <StatusBadge status={order.status} />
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
