import { ClipboardList, Plus } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { daysUntil, formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";
import { unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inbound/purchase-orders";
const CONFIG: ListConfig = {
  sortKeys: ["poNumber", "orderDate", "expectedDate", "status", "totalAmount", "createdAt"],
  defaultSort: "createdAt",
  defaultDir: "desc",
  filterKeys: ["status", "supplier"],
};
const STATUSES = ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED", "CANCELLED"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.po"))("title") };
}

export default async function PurchaseOrdersPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("inbound.view");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope] = await Promise.all([
    getTranslations("inbound.po"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canManage = can(session.user.role, "inbound.po.manage");
  const multi = scope.ids.length > 1;

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = STATUSES.find((s) => s === filters.status);
  const where = {
    warehouseId: { in: scope.ids },
    ...(q ? { OR: [{ poNumber: like }, { externalId: like }, { supplier: { name: like } }, { supplier: { code: like } }] } : {}),
    ...(status ? { status } : {}),
    ...(isUuid(filters.supplier) ? { supplierId: filters.supplier } : {}),
  };

  const db = getDb();
  const [suppliers, total] = await Promise.all([
    db.supplier.findMany({ where: await unitWhere(), orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.purchaseOrder.count({ where }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const orders = await db.purchaseOrder.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { poNumber: "desc" }],
    ...pageWindow(params),
    include: { supplier: { select: { name: true } }, warehouse: { select: { code: true } } },
  });
  const totals = await db.purchaseOrderLine.groupBy({
    by: ["purchaseOrderId"],
    where: { purchaseOrderId: { in: orders.map((o) => o.id) } },
    _sum: { qtyOrdered: true, qtyReceived: true },
  });
  const progress = new Map(totals.map((x) => [x.purchaseOrderId, { ordered: x._sum.qtyOrdered?.toNumber() ?? 0, received: x._sum.qtyReceived?.toNumber() ?? 0 }]));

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
          canManage && (
            // The banner is dark, so its button is the light secondary one.
            <Button asChild variant="secondary">
              <Link href={`${BASE}/new`}>
                <Plus aria-hidden />
                {t("new")}
              </Link>
            </Button>
          )
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "status", label: tc("status"), options: STATUSES.map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "supplier", label: t("supplier"), options: suppliers.map((s) => ({ value: s.id, label: s.name })) },
            ]}
          />
        </div>

        {orders.length === 0 ? (
          <EmptyState icon={ClipboardList} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.po"), "poNumber")}
                <TableHead>{t("supplier")}</TableHead>
                {sort(tc("status"), "status")}
                {sort(t("columns.ordered"), "orderDate")}
                {sort(t("expectedDate"), "expectedDate")}
                <TableHead className="min-w-40">{t("columns.progress")}</TableHead>
                {sort(t("total"), "totalAmount", "text-right")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => {
                const p = progress.get(order.id) ?? { ordered: 0, received: 0 };
                const pct = p.ordered > 0 ? Math.min(100, Math.round((p.received / p.ordered) * 100)) : 0;
                const late = order.expectedDate && (order.status === "EXPECTED" || order.status === "PARTIALLY_RECEIVED") ? daysUntil(order.expectedDate) : null;
                return (
                  <TableRow key={order.id}>
                    <TableCell>
                      <Link href={`${BASE}/${order.id}`} className="font-mono font-medium text-primary hover:underline">
                        {order.poNumber}
                      </Link>
                      {multi && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{order.warehouse.code}</span>}
                    </TableCell>
                    <TableCell className="max-w-56 truncate">{order.supplier.name}</TableCell>
                    <TableCell>
                      <StatusBadge status={order.status} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDateOnlyDisplay(order.orderDate, locale)}</TableCell>
                    <TableCell>
                      {order.expectedDate ? (
                        <span className={late !== null && late < 0 ? "font-medium text-destructive" : undefined}>
                          {formatDateOnlyDisplay(order.expectedDate, locale)}
                          {late !== null && late < 0 && <span className="ml-1.5 text-xs">({t("overdueDays", { days: -late })})</span>}
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("columns.progress")}>
                          <div className="h-full rounded-full bg-brand-teal" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="tabular text-xs text-muted-foreground">
                          {formatQuantity(p.received, locale)}/{formatQuantity(p.ordered, locale)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="tabular text-right">{formatUSD(order.totalAmount)}</TableCell>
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
