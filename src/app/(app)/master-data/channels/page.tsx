import { Plus, Store } from "lucide-react";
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
import { UnitTag } from "@/components/data/unit-tag";
import { getUnitScope, unitWhere } from "@/lib/unit-context";
import { can } from "@/lib/rbac/permissions";

import { CHANNEL_TYPES } from "./channel-types";

const BASE = "/master-data/channels";
const CONFIG: ListConfig = {
  sortKeys: ["code", "name", "type", "atpSharePercent", "slaHours", "isActive", "createdAt"],
  defaultSort: "code",
  filterKeys: ["status", "type"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("channels"))("title") };
}

export default async function ChannelsPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("masterdata.view");
  const raw = await searchParams;
  const [t, tc, tStatus, locale] = await Promise.all([getTranslations("channels"), getTranslations("common"), getTranslations("status"), getLocale()]);
  const canManage = can(session.user.role, "masterdata.manage");

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const type = CHANNEL_TYPES.find((value) => value === filters.type);
  const where = {
    ...(await unitWhere()),
    ...(q ? { OR: [{ code: like }, { name: like }] } : {}),
    ...(filters.status === "ACTIVE" ? { isActive: true } : filters.status === "INACTIVE" ? { isActive: false } : {}),
    ...(type ? { type } : {}),
  };

  const db = getDb();
  const total = await db.salesChannel.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const channels = await db.salesChannel.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { code: "asc" }],
    ...pageWindow(params),
    include: { businessUnit: { select: { code: true } }, _count: { select: { orders: true, listings: true } } },
  });
  const groupMode = !(await getUnitScope()).current;

  const sort = (label: string, field: string, className?: string) => (
    <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />
  );
  const filtered = !!q || !!filters.status || !!filters.type;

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
              { name: "type", label: t("type"), options: CHANNEL_TYPES.map((value) => ({ value, label: t(`types.${value}`) })) },
            ]}
          />
        </div>

        {channels.length === 0 ? (
          <EmptyState icon={Store} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.code"), "code")}
                {sort(t("columns.name"), "name")}
                {sort(t("type"), "type")}
                {sort(t("columns.atp"), "atpSharePercent", "text-right")}
                {sort(t("columns.sla"), "slaHours", "text-right")}
                <TableHead className="text-right">{t("columns.orders")}</TableHead>
                <TableHead className="text-right">{t("columns.listings")}</TableHead>
                {sort(tc("status"), "isActive")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {channels.map((channel) => (
                <TableRow key={channel.id}>
                  <TableCell>
                    <Link href={`${BASE}/${channel.id}`} className="font-mono font-medium text-primary hover:underline">
                      {channel.code}
                    </Link>
                    <UnitTag code={channel.businessUnit.code} show={groupMode} />
                  </TableCell>
                  <TableCell className="font-medium">{channel.name}</TableCell>
                  <TableCell className="text-muted-foreground">{t(`types.${channel.type}`)}</TableCell>
                  <TableCell className="tabular text-right">{t("percentShort", { percent: formatQuantity(channel.atpSharePercent.toString(), locale) })}</TableCell>
                  <TableCell className="tabular text-right">{t("hoursShort", { hours: channel.slaHours })}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(channel._count.orders, locale)}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(channel._count.listings, locale)}</TableCell>
                  <TableCell>
                    <StatusBadge status={channel.isActive ? "ACTIVE" : "INACTIVE"} />
                  </TableCell>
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
