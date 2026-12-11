import { Grid3x3, Layers, Plus, Wand2 } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { BulkBar, BulkForm, BulkRow, BulkSelectAll } from "@/components/data/bulk-table";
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
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { BIN_STATUSES, SIZES } from "@/lib/master-data/schemas";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { isUuid } from "@/lib/validation";

import { blockBinsAction, unblockBinsAction } from "./actions";

const BASE = "/master-data/bins";
const CONFIG: ListConfig = {
  sortKeys: ["code", "pickSequence", "zone", "sizeClass", "status"],
  defaultSort: "pickSequence",
  filterKeys: ["zone", "status", "size"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("title") };
}

export default async function BinsPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("masterdata.view");
  const raw = await searchParams;
  const [t, tc, tZone, tTemp, tSize, tStatus, locale, scope] = await Promise.all([
    getTranslations("bins"),
    getTranslations("common"),
    getTranslations("zoneType"),
    getTranslations("temperature"),
    getTranslations("sizeClass"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canManage = can(session.user.role, "masterdata.manage") && scope.current !== null;
  const multi = scope.ids.length > 1;

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const where = {
    warehouseId: { in: scope.ids },
    ...(q ? { OR: [{ code: like }, { barcode: like }, { aisle: like }] } : {}),
    ...(isUuid(filters.zone) ? { zoneId: filters.zone } : {}),
    ...((BIN_STATUSES as readonly string[]).includes(filters.status ?? "") ? { status: filters.status as (typeof BIN_STATUSES)[number] } : {}),
    ...((SIZES as readonly string[]).includes(filters.size ?? "") ? { sizeClass: filters.size as (typeof SIZES)[number] } : {}),
  };

  const db = getDb();
  const [zones, total] = await Promise.all([
    db.zone.findMany({
      where: { warehouseId: { in: scope.ids } },
      orderBy: [{ warehouse: { code: "asc" } }, { code: "asc" }],
      include: { warehouse: { select: { code: true } }, _count: { select: { bins: true } } },
    }),
    db.bin.count({ where }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const bins = await db.bin.findMany({
    where,
    orderBy: [params.sort === "zone" ? { zone: { code: params.dir } } : { [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    include: { zone: { select: { code: true } }, warehouse: { select: { code: true } } },
  });
  const units = await db.stockBalance.groupBy({
    by: ["binId"],
    where: { binId: { in: bins.map((b) => b.id) } },
    _sum: { qtyOnHand: true },
  });
  const unitsOf = new Map(units.map((u) => [u.binId, u._sum.qtyOnHand?.toNumber() ?? 0]));

  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={scope.current ? t("descriptionFor", { warehouse: scope.current.name }) : t("description")}
        actions={
          canManage && (
            <>
              {/* The banner is dark, so its buttons are the light secondary ones. */}
              <Button asChild variant="secondary">
                <Link href={`${BASE}/zones/new`}>
                  <Layers aria-hidden />
                  {t("newZone")}
                </Link>
              </Button>
              <Button asChild variant="secondary">
                <Link href={`${BASE}/generate`}>
                  <Wand2 aria-hidden />
                  {t("generate")}
                </Link>
              </Button>
              <Button asChild variant="secondary">
                <Link href={`${BASE}/new`}>
                  <Plus aria-hidden />
                  {t("new")}
                </Link>
              </Button>
            </>
          )
        }
      />
      <Notice searchParams={raw} />

      {can(session.user.role, "masterdata.manage") && !scope.current && (
        <p role="note" className="rounded-lg border border-warning/35 bg-warning/10 px-4 py-3 text-sm text-warning">
          {t("selectWarehouse")}
        </p>
      )}

      <section aria-label={t("zones")} className="space-y-3">
        <h2 className="flex items-center gap-2.5 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
          <span aria-hidden className="h-4 w-1 rounded-full bg-gradient-to-b from-brand-navy via-brand-teal to-brand-amber" />
          {t("zones")}
        </h2>
        <ul className="dash-stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {zones.map((zone) => (
            <li key={zone.id} className="dash-rise">
              <Link
                href={`${BASE}/zones/${zone.id}`}
                className="block rounded-xl border bg-gradient-to-br from-brand-teal/[0.07] to-card px-4 py-3 shadow-sm transition hover:-translate-y-0.5 hover:border-ring hover:shadow-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold">
                    {multi && <span className="text-muted-foreground">{zone.warehouse.code}·</span>}
                    {zone.code}
                  </span>
                  {!zone.isActive && <StatusBadge status="INACTIVE" />}
                </div>
                <p className="mt-0.5 truncate text-sm">{zone.name}</p>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>{tZone(zone.type)}</span>
                  <span aria-hidden>·</span>
                  <span>{tTemp(zone.temperatureClass)}</span>
                  <span aria-hidden>·</span>
                  <span className="tabular">{t("binCount", { count: zone._count.bins })}</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:3]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "zone", label: t("zone"), options: zones.map((z) => ({ value: z.id, label: `${multi ? `${z.warehouse.code}·` : ""}${z.code} — ${z.name}` })) },
              { name: "status", label: tc("status"), options: BIN_STATUSES.map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "size", label: t("sizeClass"), options: SIZES.map((s) => ({ value: s, label: tSize(s) })) },
            ]}
          />
        </div>

        {bins.length === 0 ? (
          <EmptyState icon={Grid3x3} title={q || Object.keys(filters).length ? tc("noResults") : t("empty")} description={q ? undefined : t("emptyHint")} />
        ) : (
          <BulkForm>
            {canManage && (
              <BulkBar
                actions={[
                  { label: t("unblock"), action: unblockBinsAction },
                  { label: t("block"), action: blockBinsAction, destructive: true },
                ]}
              />
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  {canManage && (
                    <TableHead className="w-10">
                      <BulkSelectAll />
                    </TableHead>
                  )}
                  {sort(t("columns.bin"), "code")}
                  {sort(t("zone"), "zone")}
                  {sort(t("sizeClass"), "sizeClass")}
                  {sort(t("columns.route"), "pickSequence", "text-right")}
                  <TableHead className="text-right">{t("columns.units")}</TableHead>
                  <TableHead>{t("columns.flags")}</TableHead>
                  {sort(tc("status"), "status")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {bins.map((bin) => (
                  <TableRow key={bin.id}>
                    {canManage && (
                      <TableCell>
                        <BulkRow id={bin.id} label={bin.code} />
                      </TableCell>
                    )}
                    <TableCell>
                      <Link href={`${BASE}/${bin.id}`} className="font-mono font-medium text-primary hover:underline">
                        {multi && <span className="text-muted-foreground">{bin.warehouse.code}·</span>}
                        {bin.code}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{bin.zone.code}</TableCell>
                    <TableCell>{tSize(bin.sizeClass)}</TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{bin.pickSequence || "—"}</TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(unitsOf.get(bin.id) ?? 0, locale)}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {bin.isPickFace && <Badge variant="secondary">{t("flags.pickFace")}</Badge>}
                        {!bin.allowMixedSku && <Badge variant="outline">{t("flags.singleSku")}</Badge>}
                      </span>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={bin.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </BulkForm>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
