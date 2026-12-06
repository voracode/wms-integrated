import { CalendarClock, Hourglass, Lock, LockOpen, PackageX } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addDaysToDateOnly, daysUntil, formatDateOnlyDisplay, todayInDili } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import type { Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { holdBatchAction, releaseBatchAction } from "./actions";

const BASE = "/inventory/batches";
const CONFIG: ListConfig = { sortKeys: ["expiryDate", "batchNo"], defaultSort: "expiryDate", filterKeys: ["expiry", "status"] };
const BUCKETS = ["expired", "7", "30", "90"] as const;
const STATUSES = ["AVAILABLE", "QUARANTINE", "BLOCKED"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("batchesExpiry") };
}

export default async function BatchesPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("inventory.batches.view");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope] = await Promise.all([
    getTranslations("inventory.batches"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canManage = can(session.user.role, "inventory.batches.manage");
  const db = getDb();
  const today = todayInDili();

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };

  // Only real lots (untracked stock lives in a hidden default lot) that still have stock in the warehouses in scope.
  const stocked: Prisma.BatchWhereInput = { isDefault: false, stockBalances: { some: { warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } } } };
  const bucket = (BUCKETS as readonly string[]).includes(filters.expiry ?? "") ? filters.expiry : undefined;
  const status = (STATUSES as readonly string[]).includes(filters.status ?? "") ? (filters.status as (typeof STATUSES)[number]) : undefined;
  const expiryFilter: Prisma.BatchWhereInput =
    bucket === "expired" ? { expiryDate: { lt: today } } : bucket ? { expiryDate: { gte: today, lte: addDaysToDateOnly(today, Number(bucket)) } } : {};
  const where: Prisma.BatchWhereInput = {
    ...stocked,
    ...expiryFilter,
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ batchNo: like }, { sku: { code: like } }, { sku: { name: like } }] } : {}),
  };

  const [expired, within7, within30, held] = [
    await db.batch.count({ where: { ...stocked, expiryDate: { lt: today } } }),
    await db.batch.count({ where: { ...stocked, expiryDate: { gte: today, lte: addDaysToDateOnly(today, 7) } } }),
    await db.batch.count({ where: { ...stocked, expiryDate: { gte: today, lte: addDaysToDateOnly(today, 30) } } }),
    await db.batch.count({ where: { ...stocked, status: { in: ["BLOCKED", "QUARANTINE"] } } }),
  ];

  const total = await db.batch.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const batches = await db.batch.findMany({
    where,
    // Lots without an expiry date come last whichever way the dates are sorted.
    orderBy: parsed.sort === "batchNo" ? [{ batchNo: parsed.dir }, { id: "asc" }] : [{ expiryDate: { sort: parsed.dir, nulls: "last" } }, { batchNo: "asc" }, { id: "asc" }],
    ...pageWindow(params),
    include: { sku: { select: { code: true, name: true } } },
  });
  const quantities = await db.stockBalance.groupBy({
    by: ["batchId"],
    where: { batchId: { in: batches.map((b) => b.id) }, warehouseId: { in: scope.ids } },
    _sum: { qtyOnHand: true },
  });
  const onHand = new Map(quantities.map((row) => [row.batchId, row._sum.qtyOnHand?.toNumber() ?? 0]));

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard rich icon={PackageX} accent="amber" label={t("kpis.expired")} value={String(expired)} tone={expired > 0 ? "danger" : undefined} hint={t("kpis.expiredHint")} />
        <KpiCard rich icon={Hourglass} accent="amber" label={t("kpis.within7")} value={String(within7)} tone={within7 > 0 ? "warning" : undefined} />
        <KpiCard rich icon={CalendarClock} accent="teal" label={t("kpis.within30")} value={String(within30)} />
        <KpiCard rich icon={Lock} accent="navy" label={t("kpis.held")} value={String(held)} hint={t("kpis.heldHint")} />
      </section>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:5]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "expiry", label: t("filterExpiry"), options: BUCKETS.map((b) => ({ value: b, label: t(`buckets.${b}`) })) },
              { name: "status", label: tc("status"), options: STATUSES.map((s) => ({ value: s, label: tStatus(s) })) },
            ]}
          />
        </div>

        {batches.length === 0 ? (
          <EmptyState icon={CalendarClock} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.sku")}</TableHead>
                {sort(t("columns.batch"), "batchNo")}
                {sort(t("columns.expiry"), "expiryDate")}
                <TableHead>{tc("status")}</TableHead>
                <TableHead className="text-right">{t("columns.onHand")}</TableHead>
                {canManage && <TableHead className="w-28" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {batches.map((batch) => {
                const left = batch.expiryDate ? daysUntil(batch.expiryDate) : null;
                const effective = left !== null && left < 0 ? "EXPIRED" : batch.status;
                return (
                  <TableRow key={batch.id}>
                    <TableCell>
                      <Link href={`/inventory/stock/${batch.skuId}`} className="font-mono font-medium text-primary hover:underline">
                        {batch.sku.code}
                      </Link>
                      <span className="ml-2 text-muted-foreground">{batch.sku.name}</span>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{batch.batchNo}</TableCell>
                    <TableCell>
                      {batch.expiryDate ? (
                        <span className={left !== null && left < 0 ? "font-medium text-destructive" : left !== null && left <= 30 ? "font-medium text-warning" : undefined}>
                          {formatDateOnlyDisplay(batch.expiryDate, locale)}
                          <span className="ml-1.5 text-xs">({left !== null && left < 0 ? t("daysAgo", { days: -left }) : t("daysLeft", { days: left ?? 0 })})</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={effective} />
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(onHand.get(batch.id) ?? 0, locale)}</TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        {batch.status === "AVAILABLE" ? (
                          <form action={holdBatchAction}>
                            <input type="hidden" name="id" value={batch.id} />
                            <Button type="submit" variant="outline" size="sm">
                              <Lock aria-hidden />
                              {t("hold")}
                            </Button>
                          </form>
                        ) : batch.status !== "EXPIRED" ? (
                          <form action={releaseBatchAction}>
                            <input type="hidden" name="id" value={batch.id} />
                            <Button type="submit" variant="outline" size="sm">
                              <LockOpen aria-hidden />
                              {t("release")}
                            </Button>
                          </form>
                        ) : null}
                      </TableCell>
                    )}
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
