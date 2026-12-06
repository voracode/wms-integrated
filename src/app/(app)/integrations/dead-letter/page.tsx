import { Info, Skull } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { EVENT_TYPES } from "@/lib/integration/catalog";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { deliveryWhere, parseDeliveryFilter, REPLAY_ALL_CAP } from "../_monitor/queries";
import { ReplayAllButton, ReplayButton } from "../_monitor/replay-forms";
import { When } from "../_monitor/when";

const BASE = "/integrations/dead-letter";
const CONFIG: ListConfig = {
  sortKeys: ["deadLetteredAt"],
  defaultSort: "deadLetteredAt",
  defaultDir: "desc",
  filterKeys: ["endpoint", "event"],
};
const REPLAY_HINT_ID = "dead-letter-replay-all-hint";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("deadLetterQueue") };
}

export default async function DeadLetterPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("integrations.monitor");
  const raw = await searchParams;
  const scope = await getWarehouseScope();
  const [t, tc, tNav, tSystem, locale] = await Promise.all([
    getTranslations("hub.deadLetter"),
    getTranslations("common"),
    getTranslations("nav"),
    getTranslations("system"),
    getLocale(),
  ]);

  const now = new Date();
  const parsed = parseListParams(raw, CONFIG);
  const filter = { ...parseDeliveryFilter(parsed.filters, parsed.q), status: "DEAD" as const };
  const where = deliveryWhere(filter, scope.ids);
  const db = getDb();

  const [total, endpoints] = await Promise.all([
    db.webhookDelivery.count({ where }),
    db.webhookEndpoint.findMany({ orderBy: { name: "asc" }, take: 200, select: { id: true, name: true } }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };

  // Newest first. Only these columns are read: the payload is not needed to decide whether to replay.
  const dead = await db.webhookDelivery.findMany({
    where,
    orderBy: [{ deadLetteredAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    ...pageWindow(params),
    select: {
      id: true,
      attemptCount: true,
      maxAttempts: true,
      lastHttpStatus: true,
      lastError: true,
      deadLetteredAt: true,
      deadLetterReason: true,
      replayedAt: true,
      endpoint: { select: { name: true, system: true } },
      outboxEvent: { select: { eventType: true, correlationId: true } },
    },
  });

  const carried = { endpoint: filter.endpointId, event: filter.eventType, q: filter.q };
  const filtered = !!parsed.q || Object.keys(parsed.filters).length > 0;
  const replayCount = Math.min(total, REPLAY_ALL_CAP);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero
        title={tNav("deadLetterQueue")}
        description={t("description")}
        actions={total > 0 ? <ReplayAllButton filter={carried} label={t("replayAll", { count: replayCount })} describedBy={REPLAY_HINT_ID} /> : undefined}
      />
      <Notice searchParams={raw} />

      <div className="dash-rise flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm [--i:1]">
        <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
        <div className="space-y-1">
          <p className="font-medium">{t("explain.title")}</p>
          <p className="text-muted-foreground">{t("explain.body")}</p>
          <p id={REPLAY_HINT_ID} className="text-muted-foreground">
            {t("replayAllHint", { max: REPLAY_ALL_CAP })}
          </p>
        </div>
      </div>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "endpoint", label: t("filters.endpoint"), options: endpoints.map((e) => ({ value: e.id, label: e.name })) },
              { name: "event", label: t("filters.event"), options: EVENT_TYPES.map((type) => ({ value: type, label: type })) },
            ]}
          />
        </div>

        {dead.length === 0 ? (
          <EmptyState icon={Skull} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.event")}</TableHead>
                <TableHead>{t("columns.endpoint")}</TableHead>
                <TableHead>{t("columns.reason")}</TableHead>
                <TableHead className="text-right">{t("columns.attempts")}</TableHead>
                <TableHead>{t("columns.lastAnswer")}</TableHead>
                <TableHead>{t("columns.deadSince")}</TableHead>
                <TableHead>
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dead.map((delivery) => (
                <TableRow key={delivery.id} className="align-top">
                  <TableCell>
                    <Link href={`/integrations/deliveries/${delivery.id}`} className="font-mono text-sm font-medium text-primary hover:underline">
                      {delivery.outboxEvent.eventType}
                    </Link>
                    <p className="font-mono text-xs text-muted-foreground">{delivery.outboxEvent.correlationId ?? "—"}</p>
                  </TableCell>
                  <TableCell>
                    <span className="font-medium">{delivery.endpoint.name}</span>
                    <p className="text-xs text-muted-foreground">{tSystem(delivery.endpoint.system)}</p>
                  </TableCell>
                  <TableCell className="max-w-64 text-sm whitespace-normal break-words">{delivery.deadLetterReason ?? "—"}</TableCell>
                  <TableCell className="tabular text-right">
                    {delivery.attemptCount}/{delivery.maxAttempts}
                    {delivery.replayedAt && <p className="text-xs text-muted-foreground">{t("replayedOn", { date: formatDate(delivery.replayedAt, locale) })}</p>}
                  </TableCell>
                  <TableCell className="max-w-64 text-sm whitespace-normal break-words">
                    {delivery.lastHttpStatus !== null && <span className="mr-1.5 font-mono text-xs text-muted-foreground">{t("http", { status: delivery.lastHttpStatus })}</span>}
                    {delivery.lastError ?? (delivery.lastHttpStatus === null ? "—" : "")}
                  </TableCell>
                  <TableCell>
                    <When at={delivery.deadLetteredAt} now={now} />
                  </TableCell>
                  <TableCell className="text-right">
                    <ReplayButton
                      id={delivery.id}
                      from="list"
                      filter={carried}
                      label={tc("replay")}
                      ariaLabel={t("replayRow", { event: delivery.outboxEvent.eventType, endpoint: delivery.endpoint.name })}
                    />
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
