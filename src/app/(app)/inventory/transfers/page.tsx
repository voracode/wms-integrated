import { ArrowRight, Building2, Inbox, Plus, Scale, Truck } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { TransferStatus, type Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inventory/transfers";
const CONFIG: ListConfig = {
  sortKeys: ["transferNumber", "status", "createdAt"],
  defaultSort: "createdAt",
  defaultDir: "desc",
  filterKeys: ["status", "direction", "kind"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("transfers") };
}

export default async function TransfersPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("inventory.transfer.manage");
  const canReconcile = can(session.user.role, "valuation.view");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope] = await Promise.all([
    getTranslations("inventory.transfers"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = (Object.values(TransferStatus) as string[]).includes(filters.status ?? "") ? (filters.status as TransferStatus) : undefined;
  const side: Prisma.StockTransferWhereInput =
    filters.direction === "out"
      ? { fromWarehouseId: { in: scope.ids } }
      : filters.direction === "in"
        ? { toWarehouseId: { in: scope.ids } }
        : { OR: [{ fromWarehouseId: { in: scope.ids } }, { toWarehouseId: { in: scope.ids } }] };
  const kind = filters.kind === "INTERNAL" || filters.kind === "INTER_UNIT" ? (filters.kind as "INTERNAL" | "INTER_UNIT") : undefined;
  const where: Prisma.StockTransferWhereInput = {
    AND: [side, ...(q ? [{ OR: [{ transferNumber: like }, { notes: like }] }] : []), ...(status ? [{ status }] : []), ...(kind ? [{ kind }] : [])],
  };

  const db = getDb();
  const total = await db.stockTransfer.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const transfers = await db.stockTransfer.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { transferNumber: "desc" }],
    ...pageWindow(params),
    include: {
      fromWarehouse: { select: { code: true } },
      toWarehouse: { select: { code: true } },
      fromBusinessUnit: { select: { code: true } },
      toBusinessUnit: { select: { code: true } },
      lines: { select: { qtyRequested: true, qtyShipped: true, qtyReceived: true } },
    },
  });

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          // The banner is dark, so its buttons are the light secondary ones.
          <>
            <Button asChild variant="secondary">
              <Link href={`${BASE}/new`}>
                <Plus aria-hidden />
                {t("new")}
              </Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href={`${BASE}/request`}>
                <Inbox aria-hidden />
                {t("requestNew")}
              </Link>
            </Button>
            {canReconcile && (
              <Button asChild variant="secondary">
                <Link href="/inventory/valuation/inter-unit">
                  <Scale aria-hidden />
                  {t("interUnitReport")}
                </Link>
              </Button>
            )}
          </>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "status", label: tc("status"), options: Object.values(TransferStatus).map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "direction", label: t("direction"), options: [{ value: "out", label: t("outgoing") }, { value: "in", label: t("incoming") }] },
              { name: "kind", label: t("kind"), options: [{ value: "INTERNAL", label: t("kinds.INTERNAL") }, { value: "INTER_UNIT", label: t("kinds.INTER_UNIT") }] },
            ]}
          />
        </div>

        {transfers.length === 0 ? (
          <EmptyState icon={Truck} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.number"), "transferNumber")}
                <TableHead>{t("columns.route")}</TableHead>
                {sort(tc("status"), "status")}
                <TableHead className="text-right">{t("columns.units")}</TableHead>
                <TableHead className="min-w-36">{t("columns.progress")}</TableHead>
                {sort(t("columns.created"), "createdAt")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {transfers.map((transfer) => {
                const requested = transfer.lines.reduce((s, l) => s + l.qtyRequested.toNumber(), 0);
                const shipped = transfer.lines.reduce((s, l) => s + l.qtyShipped.toNumber(), 0);
                const received = transfer.lines.reduce((s, l) => s + l.qtyReceived.toNumber(), 0);
                const pct = shipped > 0 ? Math.min(100, Math.round((received / shipped) * 100)) : 0;
                return (
                  <TableRow key={transfer.id}>
                    <TableCell>
                      <Link href={`${BASE}/${transfer.id}`} className="font-mono font-medium text-primary hover:underline">
                        {transfer.transferNumber}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-sm">
                      <span className="inline-flex items-center gap-1.5">
                        {transfer.kind === "INTER_UNIT" ? `${transfer.fromBusinessUnit.code} · ${transfer.fromWarehouse.code}` : transfer.fromWarehouse.code}
                        <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                        {transfer.kind === "INTER_UNIT" ? `${transfer.toBusinessUnit.code} · ${transfer.toWarehouse.code}` : transfer.toWarehouse.code}
                      </span>
                      {transfer.kind === "INTER_UNIT" && (
                        <Badge variant="outline" className="ml-2 gap-1 font-sans text-[11px]">
                          <Building2 className="size-3" aria-hidden />
                          {t("kinds.INTER_UNIT")}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={transfer.status} />
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(requested, locale)}</TableCell>
                    <TableCell>
                      {shipped > 0 ? (
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("columns.progress")}>
                            <div className="h-full rounded-full bg-brand-teal" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="tabular text-xs text-muted-foreground">{pct}%</span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatDate(transfer.createdAt, locale)}</TableCell>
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
