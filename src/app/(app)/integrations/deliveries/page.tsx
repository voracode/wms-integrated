import { Send } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { EVENT_TYPES } from "@/lib/integration/catalog";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { DELIVERY_STATUSES, deliveryOrder, deliveryWhere, parseDeliveryFilter, SYSTEMS } from "../_monitor/queries";
import { When } from "../_monitor/when";

const BASE = "/integrations/deliveries";
const CONFIG: ListConfig = {
  sortKeys: ["createdAt", "status", "eventType", "endpoint", "attemptCount", "lastHttpStatus", "nextAttemptAt"],
  defaultSort: "createdAt",
  defaultDir: "desc",
  filterKeys: ["status", "endpoint", "event", "system"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("deliveryMonitor") };
}

export default async function DeliveriesPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("integrations.monitor");
  const raw = await searchParams;
  const scope = await getWarehouseScope();
  const [t, tc, tNav, tSystem, tStatus] = await Promise.all([
    getTranslations("hub.deliveries"),
    getTranslations("common"),
    getTranslations("nav"),
    getTranslations("system"),
    getTranslations("status"),
  ]);

  const now = new Date();
  const parsed = parseListParams(raw, CONFIG);
  const filter = parseDeliveryFilter(parsed.filters, parsed.q);
  const where = deliveryWhere(filter, scope.ids);
  const db = getDb();

  const [total, endpoints] = await Promise.all([
    db.webhookDelivery.count({ where }),
    db.webhookEndpoint.findMany({ orderBy: { name: "asc" }, take: 200, select: { id: true, name: true } }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  const deliveries = await db.webhookDelivery.findMany({
    where,
    orderBy: deliveryOrder(params.sort, params.dir),
    ...pageWindow(params),
    select: {
      id: true,
      status: true,
      attemptCount: true,
      maxAttempts: true,
      nextAttemptAt: true,
      lastHttpStatus: true,
      createdAt: true,
      endpoint: { select: { name: true, system: true } },
      outboxEvent: { select: { eventType: true, correlationId: true, aggregateType: true } },
    },
  });

  const sort = (label: string, field: string, className?: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} className={className} />;
  const filtered = !!parsed.q || Object.keys(parsed.filters).length > 0;
  const waitingStatuses = ["PENDING", "RETRYING", "IN_FLIGHT"];

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero
        title={tNav("deliveryMonitor")}
        description={t("description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            <Link href="/integrations/dead-letter">{tNav("deadLetterQueue")}</Link>
          </Button>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "status", label: tc("status"), options: DELIVERY_STATUSES.map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "endpoint", label: t("filters.endpoint"), options: endpoints.map((e) => ({ value: e.id, label: e.name })) },
              { name: "event", label: t("filters.event"), options: EVENT_TYPES.map((type) => ({ value: type, label: type })) },
              { name: "system", label: t("filters.system"), options: SYSTEMS.map((s) => ({ value: s, label: tSystem(s) })) },
            ]}
          />
        </div>

        {deliveries.length === 0 ? (
          <EmptyState icon={Send} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.event"), "eventType")}
                <TableHead>{t("columns.reference")}</TableHead>
                {sort(t("columns.endpoint"), "endpoint")}
                {sort(tc("status"), "status")}
                {sort(t("columns.attempts"), "attemptCount", "text-right")}
                {sort(t("columns.http"), "lastHttpStatus", "text-right")}
                {sort(t("columns.nextAttempt"), "nextAttemptAt")}
                {sort(t("columns.created"), "createdAt")}
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.map((delivery) => (
                <TableRow key={delivery.id}>
                  <TableCell>
                    <Link href={`${BASE}/${delivery.id}`} className="font-mono text-sm font-medium text-primary hover:underline">
                      {delivery.outboxEvent.eventType}
                    </Link>
                    <p className="text-xs text-muted-foreground">{delivery.outboxEvent.aggregateType}</p>
                  </TableCell>
                  <TableCell className="font-mono text-sm">{delivery.outboxEvent.correlationId ?? "—"}</TableCell>
                  <TableCell>
                    <span className="font-medium">{delivery.endpoint.name}</span>
                    <p className="text-xs text-muted-foreground">{tSystem(delivery.endpoint.system)}</p>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={delivery.status} />
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {delivery.attemptCount}/{delivery.maxAttempts}
                  </TableCell>
                  <TableCell className="tabular text-right">{delivery.lastHttpStatus ?? "—"}</TableCell>
                  <TableCell>
                    <When at={waitingStatuses.includes(delivery.status) ? delivery.nextAttemptAt : null} now={now} />
                  </TableCell>
                  <TableCell>
                    <When at={delivery.createdAt} now={now} />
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
