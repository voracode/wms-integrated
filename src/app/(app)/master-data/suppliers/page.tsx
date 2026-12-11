import { Factory, Plus } from "lucide-react";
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
import { can } from "@/lib/rbac/permissions";
import { UnitTag } from "@/components/data/unit-tag";
import { getUnitScope, unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { activateSuppliersAction, deactivateSuppliersAction } from "./actions";

const BASE = "/master-data/suppliers";
const CONFIG: ListConfig = {
  sortKeys: ["code", "name", "city", "leadTimeDays", "paymentTermsDays", "isActive", "createdAt"],
  defaultSort: "code",
  filterKeys: ["status"],
};
const OPEN_PO = ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("suppliers"))("title") };
}

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("masterdata.view");
  const raw = await searchParams;
  const [t, tc, tStatus] = await Promise.all([
    getTranslations("suppliers"),
    getTranslations("common"),
    getTranslations("status"),
  ]);
  const canManage = can(session.user.role, "masterdata.manage");
  const scope = await getWarehouseScope();

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const where = {
    ...(await unitWhere()),
    ...(q ? { OR: [{ code: like }, { name: like }, { contactName: like }, { email: like }, { city: like }] } : {}),
    ...(filters.status === "ACTIVE" ? { isActive: true } : filters.status === "INACTIVE" ? { isActive: false } : {}),
  };

  const db = getDb();
  const total = await db.supplier.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const suppliers = await db.supplier.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    // The open-order count only covers warehouses the user may see (the deactivation guard itself counts all).
    include: { businessUnit: { select: { code: true } }, _count: { select: { skuLinks: true, purchaseOrders: { where: { status: { in: [...OPEN_PO] }, warehouseId: { in: scope.ids } } } } } },
  });
  const groupMode = !(await getUnitScope()).current;

  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );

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

        {suppliers.length === 0 ? (
          <EmptyState
            icon={Factory}
            title={q || filters.status ? tc("noResults") : t("empty")}
            description={q || filters.status ? undefined : t("emptyHint")}
          />
        ) : (
          <BulkForm>
            {canManage && (
              <BulkBar
                actions={[
                  { label: tc("activate"), action: activateSuppliersAction },
                  { label: tc("deactivate"), action: deactivateSuppliersAction, destructive: true },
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
                  {sort(t("columns.code"), "code")}
                  {sort(t("columns.name"), "name")}
                  <TableHead>{t("columns.contact")}</TableHead>
                  {sort(t("columns.city"), "city")}
                  {sort(t("leadTime"), "leadTimeDays", "text-right")}
                  <TableHead className="text-right">{t("columns.skus")}</TableHead>
                  <TableHead className="text-right">{t("columns.openOrders")}</TableHead>
                  {sort(tc("status"), "isActive")}
                </TableRow>
              </TableHeader>
              <TableBody>
                {suppliers.map((supplier) => (
                  <TableRow key={supplier.id}>
                    {canManage && (
                      <TableCell>
                        <BulkRow id={supplier.id} label={supplier.name} />
                      </TableCell>
                    )}
                    <TableCell>
                      <Link href={`${BASE}/${supplier.id}`} className="font-mono font-medium text-primary hover:underline">
                        {supplier.code}
                      </Link>
                      <UnitTag code={supplier.businessUnit.code} show={groupMode} />
                    </TableCell>
                    <TableCell className="font-medium">{supplier.name}</TableCell>
                    <TableCell className="text-muted-foreground">{supplier.contactName ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{[supplier.city, supplier.country].filter(Boolean).join(", ")}</TableCell>
                    <TableCell className="tabular text-right">{t("daysShort", { days: supplier.leadTimeDays })}</TableCell>
                    <TableCell className="tabular text-right">{supplier._count.skuLinks}</TableCell>
                    <TableCell className="tabular text-right">{supplier._count.purchaseOrders}</TableCell>
                    <TableCell>
                      <StatusBadge status={supplier.isActive ? "ACTIVE" : "INACTIVE"} />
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
