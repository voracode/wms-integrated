import { Activity, CheckCircle2, Inbox, ListOrdered, OctagonAlert, Plug, Repeat2, Skull, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { KpiCard } from "@/components/data/kpi-card";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDuration } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatNumber, formatPercent, formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { getUnitScope } from "@/lib/unit-context";

import { EndpointStateBadge, endpointState } from "./_monitor/endpoint-state";
import { SYSTEMS } from "./_monitor/queries";
import { loadRuntime } from "./_monitor/runtime";
import { When } from "./_monitor/when";

/** An event that has been ready to publish for longer than this means the poller is stuck or not running. */
const STALE_OUTBOX_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Below these, the attempt success rate turns amber, then red. */
const RATE_WARNING = 0.95;
const RATE_DANGER = 0.8;

/** Heartbeats come from Redis as JSON text: a malformed time reads as "unknown" rather than breaking the page. */
function parseInstant(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("integrationHub") };
}

export default async function IntegrationHubPage() {
  await requirePermission("integrations.monitor");
  const [t, tNav, tSystem, locale, unitScope] = await Promise.all([
    getTranslations("hub.overview"),
    getTranslations("nav"),
    getTranslations("system"),
    getLocale(),
    getUnitScope(),
  ]);

  const now = new Date();
  const since = new Date(now.getTime() - DAY_MS);
  const db = getDb();

  // Everything below is an aggregate, an indexed range or a LIMITed list: no table is ever loaded whole.
  const [runtime, outbox, deliveryCounts, attemptCounts, endpoints, syncStates, failures] = await Promise.all([
    loadRuntime(),
    db.outboxEvent.groupBy({
      by: ["status"],
      where: { status: { in: ["PENDING", "PROCESSING", "FAILED"] } },
      _count: { _all: true },
      _min: { availableAt: true },
    }),
    db.webhookDelivery.groupBy({
      by: ["endpointId", "status"],
      where: { status: { in: ["PENDING", "IN_FLIGHT", "RETRYING", "DEAD"] } },
      _count: { _all: true },
    }),
    db.webhookDeliveryAttempt.groupBy({ by: ["success"], where: { startedAt: { gte: since } }, _count: { _all: true } }),
    db.webhookEndpoint.findMany({
      orderBy: [{ system: "asc" }, { name: "asc" }],
      take: 200,
      select: { id: true, name: true, system: true, isActive: true, disabledAt: true, disabledReason: true, consecutiveFailures: true, lastSuccessAt: true, lastFailureAt: true },
    }),
    // Each unit is its own company with its own accounting connection: its own sync cursors, shown per unit.
    db.integrationSyncState.findMany({
      where: { businessUnitId: { in: unitScope.ids } },
      orderBy: [{ businessUnit: { code: "asc" } }, { system: "asc" }, { resource: "asc" }],
      take: 100,
      include: { businessUnit: { select: { code: true, name: true } } },
    }),
    db.webhookDeliveryAttempt.findMany({
      where: { success: false },
      orderBy: { startedAt: "desc" },
      take: 10,
      select: {
        id: true,
        startedAt: true,
        httpStatus: true,
        error: true,
        delivery: { select: { id: true, endpoint: { select: { name: true } }, outboxEvent: { select: { eventType: true, correlationId: true } } } },
      },
    }),
  ]);

  // Outbox: events waiting to be published, and how long the oldest has been ready.
  const outboxBy = new Map(outbox.map((row) => [row.status, row]));
  const waiting = (outboxBy.get("PENDING")?._count._all ?? 0) + (outboxBy.get("PROCESSING")?._count._all ?? 0);
  const outboxFailed = outboxBy.get("FAILED")?._count._all ?? 0;
  const readySince = [outboxBy.get("PENDING")?._min.availableAt, outboxBy.get("PROCESSING")?._min.availableAt]
    .filter((at): at is Date => !!at)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const oldestMs = readySince ? Math.max(0, now.getTime() - readySince.getTime()) : 0;
  const outboxStale = waiting > 0 && oldestMs > STALE_OUTBOX_MS;

  // Deliveries, per endpoint and in total.
  const perEndpoint = new Map<string, { pending: number; retrying: number; dead: number }>();
  for (const row of deliveryCounts) {
    const entry = perEndpoint.get(row.endpointId) ?? { pending: 0, retrying: 0, dead: 0 };
    if (row.status === "RETRYING") entry.retrying += row._count._all;
    else if (row.status === "DEAD") entry.dead += row._count._all;
    else entry.pending += row._count._all;
    perEndpoint.set(row.endpointId, entry);
  }
  const retrying = [...perEndpoint.values()].reduce((sum, e) => sum + e.retrying, 0);
  const dead = [...perEndpoint.values()].reduce((sum, e) => sum + e.dead, 0);

  // Attempt success rate of the last 24 hours: attempts that got a successful answer / all attempts made.
  const okAttempts = attemptCounts.find((row) => row.success)?._count._all ?? 0;
  const failedAttempts = attemptCounts.find((row) => !row.success)?._count._all ?? 0;
  const totalAttempts = okAttempts + failedAttempts;
  const rate = totalAttempts > 0 ? okAttempts / totalAttempts : null;

  const { workers, depth, redisReachable } = runtime;
  const groups = SYSTEMS.map((system) => ({ system, rows: endpoints.filter((e) => e.system === system) })).filter((g) => g.rows.length > 0);
  const num = (n: number) => formatQuantity(n, locale);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={15} />
      <PageHero
        title={tNav("integrationHub")}
        description={t("description")}
        actions={
          <>
            {/* The banner is dark, so its buttons are the light secondary ones. */}
            <Button asChild variant="secondary">
              <Link href="/integrations/deliveries">
                <ListOrdered aria-hidden />
                {tNav("deliveryMonitor")}
              </Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href="/integrations/dead-letter">
                <Skull aria-hidden />
                {tNav("deadLetterQueue")}
              </Link>
            </Button>
          </>
        }
      />

      {workers.length === 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3">
          <OctagonAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
          <div className="space-y-1 text-sm">
            <p className="font-semibold text-destructive">{redisReachable ? t("noWorker.title") : t("redisDown.title")}</p>
            <p className="text-foreground/80">{redisReachable ? t("noWorker.body") : t("redisDown.body")}</p>
          </div>
        </div>
      )}

      <section aria-label={t("kpiLabel")} className="dash-stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KpiCard
          rich
          icon={Inbox}
          label={t("kpis.outbox")}
          value={num(waiting)}
          hint={waiting > 0 ? t("kpis.outboxHint", { age: formatDuration(oldestMs) }) : t("kpis.outboxIdle")}
          tone={outboxStale ? "warning" : undefined}
        />
        <KpiCard rich icon={TriangleAlert} label={t("kpis.outboxFailed")} value={num(outboxFailed)} hint={t("kpis.outboxFailedHint")} tone={outboxFailed > 0 ? "danger" : undefined} accent="amber" />
        <KpiCard rich icon={Repeat2} label={t("kpis.retrying")} value={num(retrying)} hint={t("kpis.retryingHint")} tone={retrying > 0 ? "warning" : undefined} accent="amber" />
        <Link href="/integrations/dead-letter" className="block rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <KpiCard rich icon={Skull} label={t("kpis.dead")} value={num(dead)} hint={t("kpis.deadHint")} tone={dead > 0 ? "danger" : undefined} />
        </Link>
        <KpiCard
          rich
          icon={CheckCircle2}
          label={t("kpis.successRate")}
          value={rate === null ? "—" : formatPercent(rate, locale)}
          hint={rate === null ? t("kpis.successRateNone") : t("kpis.successRateHint", { ok: num(okAttempts), total: num(totalAttempts) })}
          tone={rate !== null && rate < RATE_DANGER ? "danger" : rate !== null && rate < RATE_WARNING ? "warning" : undefined}
          accent="teal"
        />
        {depth ? (
          <KpiCard
            rich
            icon={Activity}
            label={t("kpis.queue")}
            value={num(depth.waiting + depth.active + depth.delayed)}
            hint={t("kpis.queueHint", { waiting: num(depth.waiting), active: num(depth.active), delayed: num(depth.delayed), failed: num(depth.failed) })}
            tone={depth.failed > 0 ? "warning" : undefined}
            accent="teal"
          />
        ) : (
          <KpiCard rich icon={Activity} label={t("kpis.queue")} value={t("kpis.queueUnavailable")} hint={t("kpis.queueUnavailableHint")} tone="warning" accent="teal" />
        )}
      </section>

      {workers.length > 0 && (
        <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:7]">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("workers.title")}</CardTitle>
            <p role="status" className="text-sm text-muted-foreground">
              {t("workers.live", { count: workers.length })}
            </p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("workers.id")}</TableHead>
                <TableHead>{t("workers.started")}</TableHead>
                <TableHead>{t("workers.lastPoll")}</TableHead>
                <TableHead className="text-right">{t("workers.published")}</TableHead>
                <TableHead className="text-right">{t("workers.delivered")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {workers.map((worker) => (
                <TableRow key={worker.id}>
                  <TableCell className="font-mono text-xs">{worker.id}</TableCell>
                  <TableCell>
                    <When at={parseInstant(worker.startedAt)} now={now} />
                  </TableCell>
                  <TableCell>
                    <When at={parseInstant(worker.lastPollAt)} now={now} />
                  </TableCell>
                  <TableCell className="tabular text-right">{formatNumber(worker.published, locale)}</TableCell>
                  <TableCell className="tabular text-right">{formatNumber(worker.delivered, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:8]">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("endpoints.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("endpoints.description")}</p>
        </CardHeader>
        {groups.length === 0 ? (
          <EmptyState icon={Plug} title={t("endpoints.empty")} description={t("endpoints.emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("endpoints.name")}</TableHead>
                <TableHead>{t("endpoints.state")}</TableHead>
                <TableHead className="text-right">{t("endpoints.failures")}</TableHead>
                <TableHead>{t("endpoints.lastSuccess")}</TableHead>
                <TableHead>{t("endpoints.lastFailure")}</TableHead>
                <TableHead className="text-right">{t("endpoints.pending")}</TableHead>
                <TableHead className="text-right">{t("endpoints.retrying")}</TableHead>
                <TableHead className="text-right">{t("endpoints.dead")}</TableHead>
              </TableRow>
            </TableHeader>
            {groups.map((group) => (
              <TableBody key={group.system}>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <th scope="colgroup" colSpan={8} className="px-2 py-1.5 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {tSystem(group.system)}
                  </th>
                </TableRow>
                {group.rows.map((endpoint) => {
                  const state = endpointState(endpoint);
                  const counts = perEndpoint.get(endpoint.id) ?? { pending: 0, retrying: 0, dead: 0 };
                  return (
                    <TableRow key={endpoint.id}>
                      <TableCell className="font-medium">{endpoint.name}</TableCell>
                      <TableCell>
                        <EndpointStateBadge state={state} />
                        {state !== "active" && endpoint.disabledReason && (
                          <p className="mt-1 max-w-xs truncate text-xs text-muted-foreground" title={endpoint.disabledReason}>
                            {endpoint.disabledReason}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className={endpoint.consecutiveFailures > 0 ? "tabular text-right font-medium text-destructive" : "tabular text-right"}>{num(endpoint.consecutiveFailures)}</TableCell>
                      <TableCell>
                        <When at={endpoint.lastSuccessAt} now={now} />
                      </TableCell>
                      <TableCell>
                        <When at={endpoint.lastFailureAt} now={now} />
                      </TableCell>
                      <TableCell className="tabular text-right">{num(counts.pending)}</TableCell>
                      <TableCell className="tabular text-right">{num(counts.retrying)}</TableCell>
                      <TableCell className={counts.dead > 0 ? "tabular text-right font-medium text-destructive" : "tabular text-right"}>{num(counts.dead)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            ))}
          </Table>
        )}
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("failures.title")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("failures.description")}</p>
          </CardHeader>
          {failures.length === 0 ? (
            <EmptyState icon={CheckCircle2} title={t("failures.empty")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("failures.event")}</TableHead>
                  <TableHead>{t("failures.error")}</TableHead>
                  <TableHead>{t("failures.when")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {failures.map((attempt) => (
                  <TableRow key={attempt.id}>
                    <TableCell>
                      <Link href={`/integrations/deliveries/${attempt.delivery.id}`} className="font-mono text-xs font-medium text-primary hover:underline">
                        {attempt.delivery.outboxEvent.eventType}
                      </Link>
                      <p className="max-w-48 truncate text-xs text-muted-foreground">
                        {attempt.delivery.endpoint.name}
                        {attempt.delivery.outboxEvent.correlationId && ` · ${attempt.delivery.outboxEvent.correlationId}`}
                      </p>
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-sm" title={attempt.error ?? undefined}>
                      {attempt.httpStatus !== null && <span className="mr-1.5 font-mono text-xs text-muted-foreground">{t("failures.http", { status: attempt.httpStatus })}</span>}
                      {attempt.error ?? (attempt.httpStatus === null ? "—" : "")}
                    </TableCell>
                    <TableCell>
                      <When at={attempt.startedAt} now={now} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sync.title")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("sync.description")}</p>
          </CardHeader>
          {syncStates.length === 0 ? (
            <EmptyState icon={Repeat2} title={t("sync.empty")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("sync.unit")}</TableHead>
                  <TableHead>{t("sync.resource")}</TableHead>
                  <TableHead>{t("sync.lastSynced")}</TableHead>
                  <TableHead>{t("sync.lastStatus")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {syncStates.map((state) => (
                  <TableRow key={state.id}>
                    <TableCell title={state.businessUnit.name}>
                      <span className="font-mono text-xs font-medium">{state.businessUnit.code}</span>
                    </TableCell>
                    <TableCell>
                      <span className="font-mono text-xs font-medium">{state.resource}</span>
                      <p className="text-xs text-muted-foreground">{tSystem(state.system)}</p>
                    </TableCell>
                    <TableCell>
                      <When at={state.lastSyncedAt} now={now} />
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-sm" title={state.lastError ?? undefined}>
                      {state.lastStatus ?? "—"}
                      {state.lastError && <span className="ml-1.5 text-destructive">{state.lastError}</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}
