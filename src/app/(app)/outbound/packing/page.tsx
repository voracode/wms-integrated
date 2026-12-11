import { PackageOpen } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { lineNeed } from "@/lib/outbound/orders";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";
import type { Prisma } from "@/generated/prisma/client";

import { PriorityBadge } from "../_components/priority-badge";
import { SlaIndicator } from "../_components/sla-indicator";
import { getAtRiskMinutes } from "../_lib/sla";

const BASE = "/outbound/packing";
const CONFIG: ListConfig = { sortKeys: ["slaDueAt"], defaultSort: "slaDueAt", defaultDir: "asc" };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.packing"))("title") };
}

export default async function PackingListPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("outbound.pack");
  const raw = await searchParams;
  const [t, locale, scope, atRiskMinutes] = await Promise.all([getTranslations("outbound.packing"), getLocale(), getWarehouseScope(), getAtRiskMinutes()]);

  const parsed = parseListParams(raw, CONFIG);
  const { q } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const where: Prisma.SalesOrderWhereInput = {
    warehouseId: { in: scope.ids },
    status: { in: ["PICKED", "PACKING"] },
    ...(q ? { OR: [{ orderNumber: like }, { externalOrderId: like }, { customerName: like }] } : {}),
  };

  const db = getDb();
  const total = await db.salesOrder.count({ where });
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const now = new Date();
  const orders = await db.salesOrder.findMany({
    where,
    orderBy: [{ slaDueAt: "asc" }, { orderNumber: "asc" }],
    ...pageWindow(params),
    include: {
      warehouse: { select: { code: true } },
      lines: { select: { qtyOrdered: true, qtyCancelled: true, qtyPicked: true, qtyPacked: true } },
      packages: { where: { status: "OPEN" }, select: { packageNumber: true } },
    },
  });
  const multi = scope.ids.length > 1;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar placeholder={t("searchPlaceholder")} />
        </div>

        {orders.length === 0 ? (
          <EmptyState icon={PackageOpen} title={q ? t("noResults") : t("empty")} description={q ? undefined : t("emptyHint")} />
        ) : (
          <ul className="divide-y">
            {orders.map((order) => {
              const units = order.lines.reduce((s, l) => s + lineNeed(l).toNumber(), 0);
              const packed = order.lines.reduce((s, l) => s + l.qtyPacked.toNumber(), 0);
              return (
                <li key={order.id} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate text-sm">
                      <span className="font-mono font-medium">{order.orderNumber}</span>
                      <span className="ml-2 text-muted-foreground">{order.customerName}</span>
                    </p>
                    <p className="tabular truncate text-xs text-muted-foreground">
                      {t("packedOf", { packed: formatQuantity(packed, locale), total: formatQuantity(units, locale) })}
                      {multi && ` · ${order.warehouse.code}`}
                      {order.packages[0] && ` · ${t("cartonOpen", { carton: order.packages[0].packageNumber })}`}
                    </p>
                  </div>
                  <PriorityBadge priority={order.priority} />
                  <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={order.status} shippedAt={order.shippedAt} />
                  <StatusBadge status={order.status} />
                  <Button asChild variant={order.status === "PACKING" ? "default" : "outline"} className="min-h-11">
                    <Link href={`${BASE}/${order.id}`}>{order.status === "PACKING" ? t("continue") : t("start")}</Link>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
