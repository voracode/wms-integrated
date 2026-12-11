import { Plus, Webhook } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { unitWhere } from "@/lib/unit-context";
import { ALL_EVENTS } from "@/lib/integration/catalog";
import { requirePermission } from "@/lib/rbac/guards";

import { endpointState, StateBadge } from "../api-keys/_components/state-badge";
import { hostOf } from "./host-of";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/integrations/webhooks";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("hubAdmin"))("webhooks.title") };
}

export default async function WebhooksPage({ searchParams }: Props) {
  await requirePermission("integrations.manage");
  const [raw, t, tSystem, tu, locale] = await Promise.all([searchParams, getTranslations("hubAdmin"), getTranslations("system"), getTranslations("units"), getLocale()]);

  // Explicit select: the signing secret and the stored headers are never read here. Endpoints of the units in scope only.
  const endpoints = await getDb().webhookEndpoint.findMany({
    where: await unitWhere(),
    select: {
      id: true, name: true, system: true, businessUnit: { select: { code: true } }, url: true, subscribedEvents: true, isActive: true, consecutiveFailures: true,
      lastSuccessAt: true, lastFailureAt: true, disabledAt: true, disabledReason: true,
    },
    orderBy: [{ createdAt: "desc" }],
    take: 500,
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("webhooks.title")}
        description={t("webhooks.description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            <Link href={`${BASE}/new`}>
              <Plus aria-hidden />
              {t("webhooks.new")}
            </Link>
          </Button>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        {endpoints.length === 0 ? (
          <EmptyState
            icon={Webhook}
            title={t("webhooks.empty")}
            description={t("webhooks.emptyHint")}
            action={
              <Button asChild>
                <Link href={`${BASE}/new`}>
                  <Plus aria-hidden />
                  {t("webhooks.new")}
                </Link>
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("webhooks.columns.name")}</TableHead>
                <TableHead>{tu("unit")}</TableHead>
                <TableHead>{t("webhooks.columns.system")}</TableHead>
                <TableHead>{t("webhooks.columns.host")}</TableHead>
                <TableHead>{t("webhooks.columns.events")}</TableHead>
                <TableHead>{t("webhooks.columns.state")}</TableHead>
                <TableHead className="text-right">{t("webhooks.columns.failures")}</TableHead>
                <TableHead>{t("webhooks.columns.lastSuccess")}</TableHead>
                <TableHead>{t("webhooks.columns.lastFailure")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {endpoints.map((endpoint) => {
                const state = endpointState(endpoint);
                const all = endpoint.subscribedEvents.includes(ALL_EVENTS);
                return (
                  <TableRow key={endpoint.id}>
                    <TableCell>
                      <Link href={`${BASE}/${endpoint.id}`} className="font-medium text-primary hover:underline">
                        {endpoint.name}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{endpoint.businessUnit.code}</TableCell>
                    <TableCell>{tSystem(endpoint.system)}</TableCell>
                    <TableCell className="font-mono text-xs">{hostOf(endpoint.url)}</TableCell>
                    <TableCell className="align-top">
                      {all ? (
                        <span className="text-sm">
                          {t("webhooks.allEvents")}
                          {endpoint.subscribedEvents.filter((event) => event !== ALL_EVENTS).map((event) => (
                            <span key={event} className="block font-mono text-xs text-muted-foreground">+ {event}</span>
                          ))}
                        </span>
                      ) : (
                        <details>
                          <summary className="min-h-8 cursor-pointer rounded-sm py-1 text-sm marker:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
                            {t("webhooks.eventCount", { count: endpoint.subscribedEvents.length })}
                          </summary>
                          <ul className="mt-1 space-y-0.5 pb-2 font-mono text-xs text-muted-foreground">
                            {endpoint.subscribedEvents.map((event) => (
                              <li key={event}>{event}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </TableCell>
                    <TableCell className="align-top">
                      <div className="space-y-1 py-1">
                        <StateBadge state={state} />
                        {state === "breaker" && endpoint.disabledReason && (
                          <p className="max-w-xs text-xs whitespace-normal text-muted-foreground">{endpoint.disabledReason}</p>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="tabular text-right">{endpoint.consecutiveFailures}</TableCell>
                    <TableCell className="text-muted-foreground">{endpoint.lastSuccessAt ? formatDateTime(endpoint.lastSuccessAt, locale) : "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{endpoint.lastFailureAt ? formatDateTime(endpoint.lastFailureAt, locale) : "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("webhooks.help.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>{t("webhooks.help.intro")}</p>
          <pre className="overflow-x-auto rounded-lg border bg-muted px-4 py-3 font-mono text-xs"><code>{"X-WMS-Signature: t=<unix>,v1=<hex>\n# v1 = HMAC-SHA256(secret, \"<t>.<body>\")  (hex)\nX-WMS-Event-Id: <event id>"}</code></pre>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>{t("webhooks.help.atLeastOnce")}</li>
            <li>{t("webhooks.help.timestamp")}</li>
            <li>{t("webhooks.help.https")}</li>
            <li>{t("webhooks.help.secret")}</li>
            <li>{t("webhooks.help.breaker")}</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
