import { Plus, Warehouse } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { BulkBar, BulkForm, BulkRow, BulkSelectAll } from "@/components/data/bulk-table";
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
import { getDb } from "@/lib/db";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { UnitTag } from "@/components/data/unit-tag";
import { getUnitScope, unitWhere } from "@/lib/unit-context";

import { activateWarehousesAction, deactivateWarehousesAction } from "./actions";

const BASE = "/master-data/warehouses";
const CONFIG: ListConfig = {
  sortKeys: ["code", "name", "city", "isActive", "createdAt"],
  defaultSort: "code",
  filterKeys: ["status"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("warehouses"))("title") };
}

export default async function WarehousesPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("warehouses.manage");
  const raw = await searchParams;
  const [t, tc, tStatus] = await Promise.all([getTranslations("warehouses"), getTranslations("common"), getTranslations("status")]);

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const where = {
    ...(await unitWhere()),
    ...(q ? { OR: [{ code: like }, { name: like }, { city: like }, { municipality: like }] } : {}),
    ...(filters.status === "ACTIVE" ? { isActive: true } : filters.status === "INACTIVE" ? { isActive: false } : {}),
  };

  const db = getDb();
  const total = await db.warehouse.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const warehouses = await db.warehouse.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    include: { businessUnit: { select: { code: true } }, _count: { select: { zones: true, bins: true, userAccess: true } } },
  });
  const groupMode = !(await getUnitScope()).current;

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            <Link href={`${BASE}/new`}>
              <Plus aria-hidden />
              {t("new")}
            </Link>
          </Button>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              {
                name: "status",
                label: tc("status"),
                options: [
                  { value: "ACTIVE", label: tStatus("ACTIVE") },
                  { value: "INACTIVE", label: tStatus("INACTIVE") },
                ],
              },
            ]}
          />
        </div>

        {warehouses.length === 0 ? (
          <EmptyState icon={Warehouse} title={q || filters.status ? tc("noResults") : t("empty")} />
        ) : (
          <BulkForm>
            <BulkBar
              actions={[
                { label: tc("activate"), action: activateWarehousesAction },
                { label: tc("deactivate"), action: deactivateWarehousesAction, destructive: true },
              ]}
            />
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <BulkSelectAll />
                  </TableHead>
                  {sort(t("columns.code"), "code")}
                  {sort(t("columns.name"), "name")}
                  {sort(t("columns.location"), "city")}
                  <TableHead className="text-right">{t("columns.zones")}</TableHead>
                  <TableHead className="text-right">{t("columns.bins")}</TableHead>
                  <TableHead className="text-right">{t("columns.staff")}</TableHead>
                  {sort(tc("status"), "isActive")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {warehouses.map((warehouse) => (
                  <TableRow key={warehouse.id}>
                    <TableCell>
                      <BulkRow id={warehouse.id} label={warehouse.name} />
                    </TableCell>
                    <TableCell>
                      <Link href={`${BASE}/${warehouse.id}`} className="font-mono font-medium text-primary hover:underline">
                        {warehouse.code}
                      </Link>
                      <UnitTag code={warehouse.businessUnit.code} show={groupMode} />
                    </TableCell>
                    <TableCell className="font-medium">{warehouse.name}</TableCell>
                    <TableCell className="text-muted-foreground">{[warehouse.city, warehouse.municipality].filter(Boolean).join(" · ") || "—"}</TableCell>
                    <TableCell className="tabular text-right">{warehouse._count.zones}</TableCell>
                    <TableCell className="tabular text-right">{warehouse._count.bins}</TableCell>
                    <TableCell className="tabular text-right">{warehouse._count.userAccess}</TableCell>
                    <TableCell>
                      <StatusBadge status={warehouse.isActive ? "ACTIVE" : "INACTIVE"} />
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
