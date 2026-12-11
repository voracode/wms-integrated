import { ClipboardCheck, Hourglass, Plus, Scale, Truck, Undo2 } from "lucide-react";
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
import { formatDuration } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { RmaReason, RmaStatus, type Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/returns";
/** "age" sorts by the request date, newest first by default; the column shows how long an open return has been waiting. */
const CONFIG: ListConfig = { sortKeys: ["rmaNumber", "status", "reason", "customerName", "age"], defaultSort: "age", defaultDir: "asc", filterKeys: ["status", "reason"] };
const OPEN_STATUSES: readonly RmaStatus[] = ["RMA_PENDING", "AUTHORIZED", "IN_TRANSIT", "RECEIVED", "INSPECTED"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("returnsRma") };
}

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("rma.view");
  const raw = await searchParams;
  const [t, tc, tReason, tStatus, locale, scope] = await Promise.all([
    getTranslations("returns"),
    getTranslations("common"),
    getTranslations("rmaReason"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canIntake = can(session.user.role, "rma.intake");
  const now = new Date();

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = (Object.values(RmaStatus) as string[]).includes(filters.status ?? "") ? (filters.status as RmaStatus) : undefined;
  const reason = (Object.values(RmaReason) as string[]).includes(filters.reason ?? "") ? (filters.reason as RmaReason) : undefined;
  const where: Prisma.RmaWhereInput = {
    warehouseId: { in: scope.ids },
    ...(q ? { OR: [{ rmaNumber: like }, { externalRef: like }, { customerName: like }, { salesOrder: { is: { orderNumber: like } } }] } : {}),
    ...(status ? { status } : {}),
    ...(reason ? { reason } : {}),
  };

  const db = getDb();
  const [total, byStatus] = await Promise.all([
    db.rma.count({ where }),
    db.rma.groupBy({ by: ["status"], where: { warehouseId: { in: scope.ids } }, _count: { _all: true } }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const field = params.sort === "age" ? "requestedAt" : params.sort;
  const direction = params.sort === "age" ? (params.dir === "asc" ? "desc" : "asc") : params.dir;
  const rmas = await db.rma.findMany({
    where,
    orderBy: [{ [field]: direction }, { rmaNumber: "desc" }],
    ...pageWindow(params),
    include: {
      salesOrder: { select: { id: true, orderNumber: true } },
      warehouse: { select: { code: true } },
      lines: { select: { qtyRequested: true, qtyReceived: true } },
    },
  });

  const count = (s: RmaStatus) => byStatus.find((row) => row.status === s)?._count._all ?? 0;
  const multi = scope.ids.length > 1;
  const sort = (label: string, key: string, className?: string) => <SortHeader label={label} field={key} basePath={BASE} params={params} config={CONFIG} className={className} />;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={60} />
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          canIntake && (
            // The banner is dark, so its button is the light secondary one.
            <Button asChild variant="secondary">
              <Link href={`${BASE}/new`}>
                <Plus aria-hidden />
                {t("newButton")}
              </Link>
            </Button>
          )
        }
      />
      <Notice searchParams={raw} />

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard rich icon={Hourglass} accent="amber" label={t("kpis.pending")} value={String(count("RMA_PENDING"))} hint={t("kpis.pendingHint")} tone={count("RMA_PENDING") > 0 ? "warning" : undefined} />
        <KpiCard rich icon={Truck} accent="navy" label={t("kpis.arrival")} value={String(count("AUTHORIZED"))} hint={t("kpis.arrivalHint")} />
        <KpiCard rich icon={ClipboardCheck} accent="teal" label={t("kpis.inspection")} value={String(count("RECEIVED"))} hint={t("kpis.inspectionHint")} />
        <KpiCard rich icon={Scale} accent="navy" label={t("kpis.decision")} value={String(count("INSPECTED"))} hint={t("kpis.decisionHint")} />
      </section>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:5]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "status", label: tc("status"), options: Object.values(RmaStatus).map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "reason", label: t("reason"), options: Object.values(RmaReason).map((r) => ({ value: r, label: tReason(r) })) },
            ]}
          />
        </div>

        {rmas.length === 0 ? (
          <EmptyState
            icon={Undo2}
            title={filtered ? tc("noResults") : t("empty")}
            description={filtered ? undefined : t("emptyHint")}
            action={
              !filtered && canIntake ? (
                <Button asChild variant="outline">
                  <Link href={`${BASE}/new`}>{t("newButton")}</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.number"), "rmaNumber")}
                {sort(tc("status"), "status")}
                {sort(t("reason"), "reason")}
                {sort(t("columns.customer"), "customerName")}
                <TableHead>{t("columns.order")}</TableHead>
                <TableHead className="text-right">{t("columns.requested")}</TableHead>
                <TableHead className="text-right">{t("columns.received")}</TableHead>
                {sort(t("columns.age"), "age", "text-right")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rmas.map((rma) => {
                const requested = rma.lines.reduce((s, l) => s + l.qtyRequested.toNumber(), 0);
                const received = rma.lines.reduce((s, l) => s + l.qtyReceived.toNumber(), 0);
                const open = OPEN_STATUSES.includes(rma.status);
                return (
                  <TableRow key={rma.id}>
                    <TableCell>
                      <Link href={`${BASE}/${rma.id}`} className="font-mono font-medium text-primary hover:underline">
                        {rma.rmaNumber}
                      </Link>
                      {multi && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{rma.warehouse.code}</span>}
                      {rma.externalRef && <p className="font-mono text-[11px] text-muted-foreground">{rma.externalRef}</p>}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={rma.status} />
                    </TableCell>
                    <TableCell className="text-sm">{tReason(rma.reason)}</TableCell>
                    <TableCell className="text-sm">{rma.customerName}</TableCell>
                    <TableCell>
                      {rma.salesOrder ? (
                        <Link href={`/outbound/orders/${rma.salesOrder.id}`} className="font-mono text-sm text-primary hover:underline">
                          {rma.salesOrder.orderNumber}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(requested, locale)}</TableCell>
                    <TableCell className="tabular text-right">{received > 0 ? formatQuantity(received, locale) : "—"}</TableCell>
                    <TableCell className="tabular text-right text-sm text-muted-foreground">{open ? formatDuration(now.getTime() - rma.requestedAt.getTime()) : "—"}</TableCell>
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
