import { Plus, Truck } from "lucide-react";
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
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";

const BASE = "/master-data/couriers";
const CONFIG: ListConfig = {
  sortKeys: ["code", "name", "isActive", "createdAt"],
  defaultSort: "code",
  filterKeys: ["status"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("couriers"))("title") };
}

/** The host of a tracking link template ("track.example.com"), or null when there is none or it cannot be read. */
function hostOf(template: string | null): string | null {
  if (!template) return null;
  try {
    return new URL(template.replaceAll("{awb}", "AWB")).hostname || null;
  } catch {
    return null;
  }
}

export default async function CouriersPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("masterdata.view");
  const raw = await searchParams;
  const [t, tc, tStatus, locale] = await Promise.all([getTranslations("couriers"), getTranslations("common"), getTranslations("status"), getLocale()]);
  const canManage = can(session.user.role, "masterdata.manage");

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const where = {
    ...(q ? { OR: [{ code: like }, { name: like }] } : {}),
    ...(filters.status === "ACTIVE" ? { isActive: true } : filters.status === "INACTIVE" ? { isActive: false } : {}),
  };

  const db = getDb();
  const total = await db.courier.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const couriers = await db.courier.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    include: { _count: { select: { shipments: true } } },
  });

  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );
  const filtered = !!q || !!filters.status;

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

        {couriers.length === 0 ? (
          <EmptyState icon={Truck} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.code"), "code")}
                {sort(t("columns.name"), "name")}
                <TableHead>{t("columns.services")}</TableHead>
                <TableHead>{t("columns.tracking")}</TableHead>
                <TableHead>{t("columns.tms")}</TableHead>
                <TableHead className="text-right">{t("columns.shipments")}</TableHead>
                {sort(tc("status"), "isActive")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {couriers.map((courier) => {
                const host = hostOf(courier.trackingUrlTemplate);
                return (
                  <TableRow key={courier.id}>
                    <TableCell>
                      <Link href={`${BASE}/${courier.id}`} className="font-mono font-medium text-primary hover:underline">
                        {courier.code}
                      </Link>
                    </TableCell>
                    <TableCell className="font-medium">{courier.name}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {courier.serviceLevels.length > 0 ? courier.serviceLevels.join(", ") : <span className="font-sans text-sm text-muted-foreground">{t("noServices")}</span>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{host ?? "—"}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{courier.tmsCarrierCode ?? "—"}</TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(courier._count.shipments, locale)}</TableCell>
                    <TableCell>
                      <StatusBadge status={courier.isActive ? "ACTIVE" : "INACTIVE"} />
                    </TableCell>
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
