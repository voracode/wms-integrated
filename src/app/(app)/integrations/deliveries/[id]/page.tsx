import { CheckCircle2, XCircle } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { EVENT_CATALOG, isEventType } from "@/lib/integration/catalog";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { endpointHost, EndpointStateBadge, endpointState } from "../../_monitor/endpoint-state";
import { ReplayButton } from "../../_monitor/replay-forms";
import { When } from "../../_monitor/when";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The payload is shown as text in a bounded box; past this many characters it is cut and says so. */
const PAYLOAD_MAX_CHARS = 100_000;
const ATTEMPTS_SHOWN = 200;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("hub.deliveries"))("detailTitle") };
}

function Facts({ title, items }: { title: string; items: { label: string; value: ReactNode; wide?: boolean }[] }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b py-4">
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <dl className="grid gap-x-8 gap-y-3 p-5 sm:grid-cols-2">
        {items.map((item) => (
          <div key={item.label} className={item.wide ? "min-w-0 sm:col-span-2" : "min-w-0"}>
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="mt-0.5 text-sm font-medium break-words">{item.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

const dash = <span className="text-muted-foreground">—</span>;

export default async function DeliveryDetailPage({ params, searchParams }: Props) {
  const session = await requirePermission("integrations.monitor");
  const [{ id }, raw, t, tNav, tc, tSystem, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("hub.deliveries"),
    getTranslations("nav"),
    getTranslations("common"),
    getTranslations("system"),
    getLocale(),
  ]);
  if (!isUuid(id)) notFound();

  // Never the signing secret or the extra headers of the endpoint: only what a person needs to understand the delivery.
  const delivery = await getDb().webhookDelivery.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      attemptCount: true,
      maxAttempts: true,
      nextAttemptAt: true,
      lastAttemptAt: true,
      lastHttpStatus: true,
      lastError: true,
      deliveredAt: true,
      deadLetteredAt: true,
      deadLetterReason: true,
      replayedAt: true,
      createdAt: true,
      replayedBy: { select: { name: true } },
      endpoint: { select: { name: true, system: true, url: true, timeoutMs: true, isActive: true, disabledAt: true, disabledReason: true } },
      outboxEvent: {
        select: { id: true, warehouseId: true, eventType: true, eventVersion: true, aggregateType: true, aggregateId: true, correlationId: true, createdAt: true, status: true, attempts: true, lastError: true, payload: true },
      },
      attempts: {
        orderBy: { attemptNo: "asc" },
        take: ATTEMPTS_SHOWN,
        select: { id: true, attemptNo: true, startedAt: true, durationMs: true, httpStatus: true, success: true, error: true, responseSnippet: true },
      },
    },
  });
  // An event of one warehouse is for the people of that warehouse (its payload carries order, customer and stock data).
  if (!delivery || (delivery.outboxEvent.warehouseId && !hasWarehouseAccess(session.user, delivery.outboxEvent.warehouseId))) notFound();
  // What a receiver answered can echo what it was sent (headers, the signature, a token in its URL): administrators only.
  const showSnippets = can(session.user.role, "integrations.manage");

  const now = new Date();
  const { endpoint, outboxEvent: event } = delivery;
  const state = endpointState(endpoint);
  const payloadText = JSON.stringify(event.payload, null, 2);
  const payloadCut = payloadText.length > PAYLOAD_MAX_CHARS;
  const at = (date: Date | null) => (date ? formatDateTime(date, locale) : dash);
  const description = isEventType(event.eventType) ? EVENT_CATALOG[event.eventType] : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{event.eventType}</span>}
        description={event.correlationId ? <span className="font-mono">{event.correlationId}</span> : undefined}
        back={{ href: "/integrations/deliveries", label: tNav("deliveryMonitor") }}
        actions={
          <>
            <StatusBadge status={delivery.status} className="h-8 px-3 text-sm" />
            {delivery.status === "DEAD" && <ReplayButton id={delivery.id} from="detail" label={tc("replay")} size="default" variant="default" />}
          </>
        }
      />
      <Notice searchParams={raw} />

      {delivery.status === "DEAD" && <p className="rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">{t("replayHint")}</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Facts
          title={t("sections.event")}
          items={[
            { label: t("fields.eventType"), value: <span className="font-mono">{event.eventType}</span> },
            { label: t("fields.version"), value: event.eventVersion },
            { label: t("fields.aggregate"), value: <span className="font-mono">{event.aggregateType}</span> },
            { label: t("fields.aggregateId"), value: <span className="font-mono text-xs">{event.aggregateId}</span> },
            { label: t("fields.correlation"), value: event.correlationId ? <span className="font-mono">{event.correlationId}</span> : dash },
            { label: t("fields.eventId"), value: <span className="font-mono text-xs">{event.id}</span> },
            { label: t("fields.deliveryId"), value: <span className="font-mono text-xs">{delivery.id}</span> },
            { label: t("fields.eventCreated"), value: at(event.createdAt) },
            { label: t("fields.outboxStatus"), value: <StatusBadge status={event.status} /> },
            { label: t("fields.outboxAttempts"), value: event.attempts },
            ...(description ? [{ label: t("fields.description"), value: description, wide: true }] : []),
            ...(event.lastError ? [{ label: t("fields.outboxError"), value: event.lastError, wide: true }] : []),
          ]}
        />

        <div className="space-y-6">
          <Facts
            title={t("sections.endpoint")}
            items={[
              { label: t("fields.endpoint"), value: endpoint.name },
              { label: t("fields.system"), value: tSystem(endpoint.system) },
              { label: t("fields.state"), value: <EndpointStateBadge state={state} /> },
              { label: t("fields.timeout"), value: t("fields.timeoutValue", { seconds: endpoint.timeoutMs / 1000 }) },
              { label: t("fields.host"), value: <span className="font-mono text-xs">{endpointHost(endpoint.url) || "—"}</span>, wide: true },
              ...(state !== "active" && endpoint.disabledReason ? [{ label: t("fields.disabledReason"), value: endpoint.disabledReason, wide: true }] : []),
            ]}
          />
          <Facts
            title={t("sections.timing")}
            items={[
              { label: t("fields.attempts"), value: `${delivery.attemptCount}/${delivery.maxAttempts}` },
              { label: t("fields.lastHttp"), value: delivery.lastHttpStatus ?? dash },
              { label: t("fields.created"), value: at(delivery.createdAt) },
              { label: t("fields.lastAttempt"), value: delivery.lastAttemptAt ? <When at={delivery.lastAttemptAt} now={now} /> : dash },
              { label: t("fields.nextAttempt"), value: delivery.nextAttemptAt ? <When at={delivery.nextAttemptAt} now={now} /> : dash },
              { label: t("fields.deliveredAt"), value: at(delivery.deliveredAt) },
              { label: t("fields.deadLetteredAt"), value: at(delivery.deadLetteredAt) },
              { label: t("fields.replayedAt"), value: delivery.replayedAt ? `${formatDateTime(delivery.replayedAt, locale)}${delivery.replayedBy ? ` · ${delivery.replayedBy.name}` : ""}` : dash },
              ...(delivery.deadLetterReason ? [{ label: t("fields.deadLetterReason"), value: delivery.deadLetterReason, wide: true }] : []),
              ...(delivery.lastError ? [{ label: t("fields.lastError"), value: delivery.lastError, wide: true }] : []),
            ]}
          />
        </div>
      </div>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("sections.payload")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("payloadHint")}</p>
        </CardHeader>
        {/* Text only: the payload is data and is never interpreted as markup. The box is focusable so it can be scrolled by keyboard. */}
        <pre tabIndex={0} aria-label={t("sections.payload")} className="max-h-96 overflow-auto bg-muted/30 p-4 font-mono text-xs leading-relaxed whitespace-pre focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset">
          {payloadCut ? payloadText.slice(0, PAYLOAD_MAX_CHARS) : payloadText}
        </pre>
        {payloadCut && <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t("payloadCut", { max: PAYLOAD_MAX_CHARS })}</p>}
      </Card>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("sections.attempts")}</CardTitle>
        </CardHeader>
        {delivery.attempts.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("attemptsEmpty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">{t("attemptColumns.no")}</TableHead>
                <TableHead>{t("attemptColumns.started")}</TableHead>
                <TableHead className="text-right">{t("attemptColumns.duration")}</TableHead>
                <TableHead className="text-right">{t("attemptColumns.http")}</TableHead>
                <TableHead>{t("attemptColumns.result")}</TableHead>
                <TableHead>{t("attemptColumns.error")}</TableHead>
                <TableHead>{t("attemptColumns.response")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {delivery.attempts.map((attempt) => (
                <TableRow key={attempt.id} className="align-top">
                  <TableCell className="tabular text-right font-medium">{attempt.attemptNo}</TableCell>
                  <TableCell>
                    <When at={attempt.startedAt} now={now} />
                  </TableCell>
                  <TableCell className="tabular text-right">{attempt.durationMs === null ? "—" : t("attemptColumns.ms", { ms: attempt.durationMs })}</TableCell>
                  <TableCell className="tabular text-right">{attempt.httpStatus ?? "—"}</TableCell>
                  <TableCell>
                    {attempt.success ? (
                      <span className="inline-flex items-center gap-1.5 text-success">
                        <CheckCircle2 className="size-4" aria-hidden />
                        {t("attemptColumns.ok")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-destructive">
                        <XCircle className="size-4" aria-hidden />
                        {t("attemptColumns.failed")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-72 text-sm whitespace-normal break-words">{attempt.error ?? "—"}</TableCell>
                  <TableCell className="max-w-96 font-mono text-xs whitespace-pre-wrap break-words">{showSnippets ? (attempt.responseSnippet ?? "—") : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {delivery.attempts.length >= ATTEMPTS_SHOWN && <p className="border-t px-4 py-2 text-xs text-muted-foreground">{t("attemptsCut", { max: ATTEMPTS_SHOWN })}</p>}
      </Card>
    </div>
  );
}
