import { KeyRound, Power, PowerOff } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ActionForm } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { requireVisibleUnit } from "@/lib/unit-context";
import { headerNames } from "@/lib/integration/headers";
import { requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { ConfirmAction } from "../../api-keys/_components/confirm-action";
import { endpointState, StateBadge } from "../../api-keys/_components/state-badge";
import { disableEndpointAction, enableEndpointAction, rotateEndpointSecretAction, updateEndpointAction } from "../actions";
import { EndpointFields } from "../endpoint-fields";
import { PingButton } from "../ping-button";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/integrations/webhooks";

/**
 * Everything the screen needs and nothing secret. The signing secret is never selected; the stored headers are read
 * only to list their NAMES (`headerNames`), the values are dropped here.
 */
async function load(idParam: string) {
  if (!isUuid(idParam)) notFound();
  const row = await getDb().webhookEndpoint.findUnique({
    where: { id: idParam },
    select: {
      id: true, name: true, system: true, businessUnitId: true, businessUnit: { select: { code: true, name: true } }, url: true, subscribedEvents: true, isActive: true, timeoutMs: true, maxAttempts: true,
      headers: true, consecutiveFailures: true, lastSuccessAt: true, lastFailureAt: true, disabledAt: true, disabledReason: true, createdAt: true,
    },
  });
  if (!row) notFound();
  await requireVisibleUnit(row.businessUnitId);
  const { headers, ...endpoint } = row;
  return { ...endpoint, headerNames: headerNames(headers) };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // The title carries the endpoint name: check access before reading anything.
  await requirePermission("integrations.manage");
  return { title: (await load((await params).id)).name };
}

export default async function EndpointPage({ params, searchParams }: Props) {
  await requirePermission("integrations.manage");
  const [{ id }, raw, t, tSystem, tu, locale] = await Promise.all([params, searchParams, getTranslations("hubAdmin"), getTranslations("system"), getTranslations("units"), getLocale()]);
  const endpoint = await load(id);
  const state = endpointState(endpoint);
  const on = state === "active";

  const facts: [string, string][] = [
    [tu("unit"), `${endpoint.businessUnit.code} — ${endpoint.businessUnit.name}`],
    [t("webhooks.columns.system"), tSystem(endpoint.system)],
    [t("webhooks.columns.failures"), String(endpoint.consecutiveFailures)],
    [t("webhooks.columns.lastSuccess"), endpoint.lastSuccessAt ? formatDateTime(endpoint.lastSuccessAt, locale) : "—"],
    [t("webhooks.columns.lastFailure"), endpoint.lastFailureAt ? formatDateTime(endpoint.lastFailureAt, locale) : "—"],
    [t("webhooks.createdAt"), formatDateTime(endpoint.createdAt, locale)],
    ...(endpoint.disabledAt ? ([[t("webhooks.disabledAt"), formatDateTime(endpoint.disabledAt, locale)]] as [string, string][]) : []),
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={endpoint.name}
        description={<span className="font-mono">{endpoint.url}</span>}
        back={{ href: BASE, label: t("webhooks.title") }}
        actions={<StateBadge state={state} className="h-8 px-3 text-sm" />}
      />
      <Notice searchParams={raw} />

      {!on && (
        <p role="status" className="rounded-lg border border-warning/35 bg-warning/10 px-4 py-3 text-sm text-warning">
          <span className="font-medium">{state === "breaker" ? t("webhooks.breakerNotice") : t("webhooks.offNotice")}</span>
          {endpoint.disabledReason && <span className="mt-1 block text-foreground">{endpoint.disabledReason}</span>}
        </p>
      )}

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium break-all">{value}</dd>
          </div>
        ))}
      </dl>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("webhooks.operationsTitle")}</CardTitle>
          <CardDescription>{t("webhooks.operationsDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{on ? t("webhooks.disableHint") : t("webhooks.enableHint")}</p>
            {on ? (
              <ConfirmAction
                action={disableEndpointAction}
                hidden={{ id: endpoint.id }}
                label={t("webhooks.disable")}
                icon={<PowerOff aria-hidden />}
                confirmTitle={t("webhooks.disableConfirmTitle")}
                confirmBody={t("webhooks.disableConfirmBody", { name: endpoint.name })}
                confirmLabel={t("webhooks.disableConfirm")}
                destructive
              />
            ) : (
              <form action={enableEndpointAction}>
                <input type="hidden" name="id" value={endpoint.id} />
                <Button type="submit">
                  <Power aria-hidden />
                  {t("webhooks.enable")}
                </Button>
              </form>
            )}
          </div>

          <div className="space-y-2 border-t pt-6">
            <p className="text-sm text-muted-foreground">{t("webhooks.pingHint")}</p>
            <PingButton id={endpoint.id} disabled={!on} />
          </div>

          <div className="space-y-2 border-t pt-6">
            <p className="text-sm text-muted-foreground">{t("webhooks.rotateHint")}</p>
            <ConfirmAction
              action={rotateEndpointSecretAction}
              hidden={{ id: endpoint.id }}
              label={t("webhooks.rotate")}
              icon={<KeyRound aria-hidden />}
              confirmTitle={t("webhooks.rotateConfirmTitle")}
              confirmBody={t("webhooks.rotateConfirmBody", { name: endpoint.name })}
              confirmLabel={t("webhooks.rotateConfirm")}
              secretTitle={t("webhooks.rotatedTitle")}
              secretDescription={t("webhooks.issuedDescription")}
            />
          </div>
        </CardContent>
      </Card>

      <ActionForm action={updateEndpointAction} hidden={{ id: endpoint.id }} cancelHref={BASE}>
        <EndpointFields
          editing
          unit={endpoint.businessUnit}
          storedHeaderNames={endpoint.headerNames}
          defaults={{
            name: endpoint.name,
            system: endpoint.system,
            url: endpoint.url,
            subscribedEvents: endpoint.subscribedEvents,
            timeoutMs: endpoint.timeoutMs,
            maxAttempts: endpoint.maxAttempts,
          }}
        />
      </ActionForm>
    </div>
  );
}
