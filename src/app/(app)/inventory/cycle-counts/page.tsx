import { ClipboardCheck, Plus } from "lucide-react";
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
import { StockCountStatus, type Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inventory/cycle-counts";
const CONFIG: ListConfig = { sortKeys: ["countNumber", "status", "createdAt"], defaultSort: "createdAt", defaultDir: "desc", filterKeys: ["status"] };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("cycleCounts") };
}

export default async function CycleCountsPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("inventory.count.perform");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope] = await Promise.all([
    getTranslations("inventory.counts"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canManage = can(session.user.role, "inventory.count.manage");

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = (Object.values(StockCountStatus) as string[]).includes(filters.status ?? "") ? (filters.status as StockCountStatus) : undefined;
  const where: Prisma.StockCountWhereInput = {
    warehouseId: { in: scope.ids },
    ...(q ? { OR: [{ countNumber: like }, { notes: like }] } : {}),
    ...(status ? { status } : {}),
  };

  const db = getDb();
  const total = await db.stockCount.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const counts = await db.stockCount.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { countNumber: "desc" }],
    ...pageWindow(params),
    include: { warehouse: { select: { code: true } }, zone: { select: { code: true } }, _count: { select: { lines: true } } },
  });
  const counted = await db.stockCountLine.groupBy({
    by: ["stockCountId"],
    where: { stockCountId: { in: counts.map((c) => c.id) }, status: { in: ["COUNTED", "VERIFIED"] } },
    _count: { _all: true },
  });
  const progress = new Map(counted.map((row) => [row.stockCountId, row._count._all]));
  const multi = scope.ids.length > 1;

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          canManage && (
            // The banner is dark, so its buttons are the light secondary ones.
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
            filters={[{ name: "status", label: tc("status"), options: Object.values(StockCountStatus).map((s) => ({ value: s, label: tStatus(s) })) }]}
          />
        </div>

        {counts.length === 0 ? (
          <EmptyState icon={ClipboardCheck} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.number"), "countNumber")}
                <TableHead>{t("columns.type")}</TableHead>
                {sort(tc("status"), "status")}
                <TableHead>{t("columns.scope")}</TableHead>
                <TableHead className="text-right">{t("columns.counted")}</TableHead>
                {sort(t("columns.created"), "createdAt")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {counts.map((count) => (
                <TableRow key={count.id}>
                  <TableCell>
                    <Link href={`${BASE}/${count.id}`} className="font-mono font-medium text-primary hover:underline">
                      {count.countNumber}
                    </Link>
                    {multi && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{count.warehouse.code}</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{t(`types.${count.type}`)}</Badge>
                    {count.isBlind && <span className="ml-2 text-xs text-muted-foreground">{t("blind")}</span>}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={count.status} />
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{count.zone?.code ?? t("wholeWarehouse")}</TableCell>
                  <TableCell className="tabular text-right text-sm">
                    {progress.get(count.id) ?? 0}/{count._count.lines}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{formatDate(count.createdAt, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
