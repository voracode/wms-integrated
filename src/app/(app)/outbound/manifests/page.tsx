import { ClipboardList } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { ManifestStatus, type Prisma } from "@/generated/prisma/client";

import { createManifestAction } from "./actions";

const BASE = "/outbound/manifests";
const CONFIG: ListConfig = {
  sortKeys: ["manifestNumber", "status", "createdAt"],
  defaultSort: "createdAt",
  defaultDir: "desc",
  filterKeys: ["status"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.manifests"))("title") };
}

export default async function ManifestsPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("outbound.ship");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope] = await Promise.all([
    getTranslations("outbound.manifests"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
  ]);

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = (Object.values(ManifestStatus) as string[]).includes(filters.status ?? "") ? (filters.status as ManifestStatus) : undefined;
  const where: Prisma.DispatchManifestWhereInput = {
    AND: [
      { warehouseId: { in: scope.ids } },
      ...(q ? [{ OR: [{ manifestNumber: like }, { driverName: like }, { courier: { name: like } }] }] : []),
      ...(status ? [{ status }] : []),
    ],
  };

  const db = getDb();
  const [total, couriers] = await Promise.all([
    db.dispatchManifest.count({ where }),
    db.courier.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const manifests = await db.dispatchManifest.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { manifestNumber: "desc" }],
    ...pageWindow(params),
    include: { courier: { select: { code: true, name: true } }, warehouse: { select: { code: true } }, _count: { select: { shipments: true } } },
  });

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;
  const filtered = !!q || Object.keys(filters).length > 0;
  const multi = scope.ids.length > 1;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <ActionForm action={createManifestAction} submitLabel={t("create")}>
        <FormSection title={t("createTitle")} description={t("createHint")}>
          <FieldSelect
            name="warehouseId"
            label={t("warehouse")}
            required
            defaultValue={scope.current?.id ?? ""}
            options={scope.available.map((w) => ({ value: w.id, label: `${w.code} — ${w.name}` }))}
            emptyLabel={t("chooseWarehouse")}
          />
          <FieldSelect name="courierId" label={t("courier")} required options={couriers.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }))} emptyLabel={t("chooseCourier")} />
        </FormSection>
      </ActionForm>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        <div className="border-b p-4">
          <ListToolbar placeholder={t("searchPlaceholder")} filters={[{ name: "status", label: tc("status"), options: Object.values(ManifestStatus).map((s) => ({ value: s, label: tStatus(s) })) }]} />
        </div>

        {manifests.length === 0 ? (
          <EmptyState icon={ClipboardList} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.manifest"), "manifestNumber")}
                <TableHead>{t("courier")}</TableHead>
                <TableHead className="text-right">{t("columns.parcels")}</TableHead>
                {sort(tc("status"), "status")}
                {sort(t("columns.created"), "createdAt")}
                <TableHead>{t("columns.handedOver")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {manifests.map((manifest) => (
                <TableRow key={manifest.id}>
                  <TableCell>
                    <Link href={`${BASE}/${manifest.id}`} className="font-mono font-medium text-primary hover:underline">
                      {manifest.manifestNumber}
                    </Link>
                    {multi && <span className="ml-2 font-mono text-xs text-muted-foreground">{manifest.warehouse.code}</span>}
                  </TableCell>
                  <TableCell className="text-sm">{manifest.courier.name}</TableCell>
                  <TableCell className="tabular text-right">{manifest._count.shipments}</TableCell>
                  <TableCell>
                    <StatusBadge status={manifest.status} />
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{formatDateTime(manifest.createdAt, locale)}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{manifest.handedOverAt ? formatDateTime(manifest.handedOverAt, locale) : "—"}</TableCell>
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
