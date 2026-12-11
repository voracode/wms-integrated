import { BadgeCheck, Barcode, Plus, Tags } from "lucide-react";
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
import { formatUnitCost } from "@/lib/currency";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { SKU_STATUSES, TEMPERATURES, TRACKING } from "@/lib/master-data/schemas";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";
import { UnitTag } from "@/components/data/unit-tag";
import { categoryUnitWhere, getUnitScope, unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { activateSkusAction, deactivateSkusAction } from "./actions";

const BASE = "/master-data/skus";
const CONFIG: ListConfig = {
  sortKeys: ["code", "name", "category", "status", "standardCost", "listPrice", "createdAt"],
  defaultSort: "code",
  filterKeys: ["category", "status", "tracking", "temp"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("skus"))("title") };
}

const oneOfValues = <T extends string>(values: readonly T[], candidate: string | undefined): T | undefined =>
  values.find((v) => v === candidate);

export default async function SkusPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("masterdata.view");
  const raw = await searchParams;
  const [t, tc, tStatus, tTrack, tTemp, locale, scope] = await Promise.all([
    getTranslations("skus"),
    getTranslations("common"),
    getTranslations("status"),
    getTranslations("tracking"),
    getTranslations("temperature"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const [units, categoryWhere, unitScope] = await Promise.all([unitWhere(), categoryUnitWhere(), getUnitScope()]);
  const groupMode = !unitScope.current;
  const canManage = can(session.user.role, "masterdata.manage");

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = oneOfValues(SKU_STATUSES, filters.status);
  const tracking = oneOfValues(TRACKING, filters.tracking);
  const temperature = oneOfValues(TEMPERATURES, filters.temp);
  const where = {
    ...units,
    ...(q ? { OR: [{ code: like }, { name: like }, { brand: like }, { externalId: like }, { barcodes: { some: { barcode: { contains: q } } } }] } : {}),
    ...(isUuid(filters.category) ? { categoryId: filters.category } : {}),
    ...(status ? { status } : {}),
    ...(tracking ? { trackingType: tracking } : {}),
    ...(temperature ? { temperatureClass: temperature } : {}),
  };

  const db = getDb();
  const [categories, total] = await Promise.all([
    db.skuCategory.findMany({ where: categoryWhere, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    db.sku.count({ where }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const skus = await db.sku.findMany({
    where,
    orderBy: [params.sort === "category" ? { category: { code: params.dir } } : { [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    include: { businessUnit: { select: { code: true } }, category: { select: { code: true } }, barcodes: { where: { isPrimary: true }, select: { barcode: true }, take: 1 } },
  });

  const stock = await db.stockBalance.groupBy({
    by: ["skuId"],
    where: { skuId: { in: skus.map((s) => s.id) }, warehouseId: { in: scope.ids }, status: "AVAILABLE" },
    _sum: { qtyOnHand: true },
  });
  const availableOf = new Map(stock.map((s) => [s.skuId, s._sum.qtyOnHand?.toNumber() ?? 0]));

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
            <>
              {/* The banner is dark, so its buttons are the light secondary ones. */}
              <Button asChild variant="secondary">
                <Link href={`${BASE}/categories`}>
                  <Tags aria-hidden />
                  {t("categories")}
                </Link>
              </Button>
              <Button asChild variant="secondary">
                <Link href={`${BASE}/brands`}>
                  <BadgeCheck aria-hidden />
                  {t("brands")}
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

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "category", label: t("category"), options: categories.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` })) },
              { name: "status", label: tc("status"), options: SKU_STATUSES.map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "tracking", label: t("tracking"), options: TRACKING.map((v) => ({ value: v, label: tTrack(v) })) },
              { name: "temp", label: t("temperature"), options: TEMPERATURES.map((v) => ({ value: v, label: tTemp(v) })) },
            ]}
          />
        </div>

        {skus.length === 0 ? (
          <EmptyState icon={Barcode} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <BulkForm>
            {canManage && (
              <BulkBar
                actions={[
                  { label: tc("activate"), action: activateSkusAction },
                  { label: tc("deactivate"), action: deactivateSkusAction, destructive: true },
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
                  {sort(t("columns.sku"), "code")}
                  {sort(t("columns.name"), "name")}
                  {sort(t("category"), "category")}
                  <TableHead>{t("columns.handling")}</TableHead>
                  {sort(t("standardCost"), "standardCost", "text-right")}
                  <TableHead className="text-right">{t("columns.available")}</TableHead>
                  {sort(tc("status"), "status")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {skus.map((sku) => (
                  <TableRow key={sku.id}>
                    {canManage && (
                      <TableCell>
                        <BulkRow id={sku.id} label={sku.code} />
                      </TableCell>
                    )}
                    <TableCell>
                      <Link href={`${BASE}/${sku.id}`} className="font-mono font-medium text-primary hover:underline">
                        {sku.code}
                      </Link>
                      <UnitTag code={sku.businessUnit.code} show={groupMode} />
                      {sku.barcodes[0] && <p className="font-mono text-[11px] text-muted-foreground">{sku.barcodes[0].barcode}</p>}
                    </TableCell>
                    <TableCell className="max-w-72">
                      <span className="block truncate font-medium">{sku.name}</span>
                      {sku.brand && <span className="text-xs text-muted-foreground">{sku.brand}</span>}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{sku.category.code}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {sku.trackingType !== "NONE" && <Badge variant="secondary">{tTrack(sku.trackingType)}</Badge>}
                        {sku.hasExpiry && <Badge variant="outline">{t("flags.expiry")}</Badge>}
                        {sku.allocationStrategy === "FEFO" && <Badge variant="outline">FEFO</Badge>}
                        {sku.temperatureClass !== "AMBIENT" && <Badge variant="outline">{tTemp(sku.temperatureClass).split(" ")[0]}</Badge>}
                        {sku.isHazmat && <Badge variant="destructive">{t("flags.hazmat")}</Badge>}
                      </span>
                    </TableCell>
                    <TableCell className="tabular text-right">{formatUnitCost(sku.standardCost)}</TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(availableOf.get(sku.id) ?? 0, locale)}</TableCell>
                    <TableCell>
                      <StatusBadge status={sku.status} />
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
