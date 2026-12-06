import { ScrollText } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { Pagination } from "@/components/data/pagination";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { diliDayRange, formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { StockMovementType, StockStatus, type Prisma } from "@/generated/prisma/client";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

const BASE = "/inventory/ledger";
const CONFIG: ListConfig = {
  sortKeys: ["occurredAt"],
  defaultSort: "occurredAt",
  defaultDir: "desc",
  filterKeys: ["type", "status", "from", "to"],
  pageSizes: [25, 50, 100],
  defaultPageSize: 50,
};
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** A Dili calendar day typed in the filter → the instant range it covers, or null when it is not a real date. */
function dayStart(key: string | undefined): Date | null {
  if (!key || !DATE_KEY.test(key)) return null;
  try {
    return diliDayRange(key).from;
  } catch {
    return null;
  }
}
function dayEnd(key: string | undefined): Date | null {
  if (!key || !DATE_KEY.test(key)) return null;
  try {
    return diliDayRange(key).to;
  } catch {
    return null;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("stockLedger") };
}

export default async function LedgerPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("inventory.ledger.view");
  const raw = await searchParams;
  const [t, tc, tMovement, tStock, locale, scope] = await Promise.all([
    getTranslations("inventory.ledger"),
    getTranslations("common"),
    getTranslations("movement"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const type = (Object.values(StockMovementType) as string[]).includes(filters.type ?? "") ? (filters.type as StockMovementType) : undefined;
  const status = (Object.values(StockStatus) as string[]).includes(filters.status ?? "") ? (filters.status as StockStatus) : undefined;
  const from = dayStart(filters.from);
  const to = dayEnd(filters.to);

  const where: Prisma.StockLedgerWhereInput = {
    warehouseId: { in: scope.ids },
    ...(q ? { OR: [{ sku: { code: like } }, { sku: { name: like } }, { referenceNo: like }, { bin: { code: like } }, { batch: { batchNo: like } }] } : {}),
    ...(type ? { movementType: type } : {}),
    ...(status ? { stockStatus: status } : {}),
    ...(from || to ? { occurredAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
  };

  const db = getDb();
  const total = await db.stockLedger.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const rows = await db.stockLedger.findMany({
    where,
    orderBy: { seq: parsed.dir },
    ...pageWindow(params),
    include: {
      sku: { select: { code: true, name: true } },
      bin: { select: { code: true } },
      batch: { select: { batchNo: true, isDefault: true } },
      warehouse: { select: { code: true } },
      performedBy: { select: { name: true } },
    },
  });
  const multi = scope.ids.length > 1;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHero title={t("title")} description={t("description")} />

      {/* A plain GET form: the URL stays the single source of truth and no script is needed. */}
      <form method="get" className="dash-rise grid gap-3 rounded-xl border bg-gradient-to-br from-brand-teal/[0.06] to-card p-4 shadow-sm [--i:1] sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))_auto]">
        <Input name="q" defaultValue={q} placeholder={t("searchPlaceholder")} aria-label={tc("search")} autoComplete="off" />
        <NativeSelect name="type" defaultValue={filters.type ?? ""} aria-label={t("type")}>
          <option value="">{t("type")}</option>
          {Object.values(StockMovementType).map((value) => (
            <option key={value} value={value}>{tMovement(value)}</option>
          ))}
        </NativeSelect>
        <NativeSelect name="status" defaultValue={filters.status ?? ""} aria-label={t("stockStatus")}>
          <option value="">{t("stockStatus")}</option>
          {Object.values(StockStatus).map((value) => (
            <option key={value} value={value}>{tStock(value)}</option>
          ))}
        </NativeSelect>
        <Input type="date" name="from" defaultValue={filters.from ?? ""} aria-label={t("from")} />
        <Input type="date" name="to" defaultValue={filters.to ?? ""} aria-label={t("to")} />
        <div className="flex items-center gap-2">
          <Button type="submit">{tc("filter")}</Button>
          {filtered && (
            <Button asChild variant="ghost">
              <Link href={BASE}>{tc("clearFilters")}</Link>
            </Button>
          )}
        </div>
      </form>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        {rows.length === 0 ? (
          <EmptyState icon={ScrollText} title={filtered ? tc("noResults") : t("empty")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("time")}</TableHead>
                <TableHead>{t("type")}</TableHead>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead>{t("columns.bin")}</TableHead>
                <TableHead>{t("stockStatus")}</TableHead>
                <TableHead className="text-right">{t("columns.change")}</TableHead>
                <TableHead className="text-right">{t("columns.after")}</TableHead>
                <TableHead>{t("columns.reference")}</TableHead>
                <TableHead>{t("columns.user")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(row.occurredAt, locale)}</TableCell>
                  <TableCell className="text-sm font-medium whitespace-nowrap">{tMovement(row.movementType)}</TableCell>
                  <TableCell>
                    <span className="font-mono font-medium">{row.sku.code}</span>
                    {!row.batch.isDefault && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{row.batch.batchNo}</span>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {multi && <span className="mr-1 text-muted-foreground">{row.warehouse.code}</span>}
                    {row.bin?.code ?? "—"}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={row.stockStatus} />
                  </TableCell>
                  <TableCell className={`tabular text-right font-semibold ${row.qtyChange.isNegative() ? "text-destructive" : "text-success"}`}>
                    {row.qtyChange.isPositive() ? "+" : ""}
                    {formatQuantity(row.qtyChange.toString(), locale)}
                  </TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(row.qtyAfter.toString(), locale)}</TableCell>
                  <TableCell className="font-mono text-xs">{row.referenceNo ?? "—"}</TableCell>
                  <TableCell className="max-w-32 truncate text-xs text-muted-foreground">{row.performedBy?.name ?? "—"}</TableCell>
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
