import { Ban, RefreshCw } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ActionForm } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate, formatDateTime, toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { requireVisibleUnit } from "@/lib/unit-context";
import { requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { ConfirmAction } from "../_components/confirm-action";
import { apiKeyState, StateBadge } from "../_components/state-badge";
import { revokeApiKeyAction, rotateApiKeyAction, updateApiKeyAction } from "../actions";
import { ApiKeyFields } from "../api-key-fields";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/integrations/api-keys";

/** Everything the screen needs and nothing secret: the key hash is never selected. */
async function load(idParam: string) {
  if (!isUuid(idParam)) notFound();
  const key = await getDb().apiKey.findUnique({
    where: { id: idParam },
    select: {
      id: true, name: true, system: true, businessUnitId: true, businessUnit: { select: { code: true, name: true } }, keyPrefix: true, scopes: true, allowedChannels: true, isActive: true, rateLimitPerMinute: true,
      expiresAt: true, revokedAt: true, lastUsedAt: true, lastUsedIp: true, createdAt: true,
    },
  });
  if (!key) notFound();
  await requireVisibleUnit(key.businessUnitId);
  return key;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // The title carries the key name: check access before reading anything.
  await requirePermission("integrations.manage");
  return { title: (await load((await params).id)).name };
}

export default async function ApiKeyPage({ params, searchParams }: Props) {
  await requirePermission("integrations.manage");
  const [{ id }, raw, t, tSystem, tu, locale] = await Promise.all([params, searchParams, getTranslations("hubAdmin"), getTranslations("system"), getTranslations("units"), getLocale()]);
  const key = await load(id);
  const state = apiKeyState(key, new Date());
  const revoked = key.revokedAt !== null;

  const facts: [string, string][] = [
    [tu("unit"), `${key.businessUnit.code} — ${key.businessUnit.name}`],
    [t("keys.columns.system"), tSystem(key.system)],
    [t("keys.columns.prefix"), key.keyPrefix],
    [t("keys.createdAt"), formatDateTime(key.createdAt, locale)],
    [t("keys.columns.lastUsed"), key.lastUsedAt ? `${formatDateTime(key.lastUsedAt, locale)}${key.lastUsedIp ? ` · ${key.lastUsedIp}` : ""}` : t("keys.neverUsed")],
    [t("keys.columns.expires"), key.expiresAt ? formatDate(key.expiresAt, locale) : t("keys.never")],
    ...(key.revokedAt ? ([[t("keys.revokedAt"), formatDateTime(key.revokedAt, locale)]] as [string, string][]) : []),
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={key.name}
        description={<span className="font-mono">{key.keyPrefix}</span>}
        back={{ href: BASE, label: t("keys.title") }}
        actions={<StateBadge state={state} className="h-8 px-3 text-sm" />}
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium break-all">{value}</dd>
          </div>
        ))}
      </dl>

      {revoked && (
        <p role="status" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive">
          {t("keys.revokedNotice")}
        </p>
      )}

      <ActionForm action={updateApiKeyAction} hidden={{ id: key.id }} cancelHref={BASE} readOnly={revoked}>
        <ApiKeyFields
          editing
          unit={key.businessUnit}
          defaults={{
            name: key.name,
            system: key.system,
            scopes: key.scopes,
            rateLimitPerMinute: key.rateLimitPerMinute,
            expiresOn: key.expiresAt ? toDiliDateKey(key.expiresAt) : "",
            channels: key.allowedChannels.join(", "),
            isActive: key.isActive,
          }}
        />
      </ActionForm>

      {!revoked && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("keys.dangerTitle")}</CardTitle>
            <CardDescription>{t("keys.dangerDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t("keys.rotateHint")}</p>
              <ConfirmAction
                action={rotateApiKeyAction}
                hidden={{ id: key.id }}
                label={t("keys.rotate")}
                icon={<RefreshCw aria-hidden />}
                confirmTitle={t("keys.rotateConfirmTitle")}
                confirmBody={t("keys.rotateConfirmBody", { name: key.name })}
                confirmLabel={t("keys.rotateConfirm")}
                secretTitle={t("keys.rotatedTitle")}
                secretDescription={t("keys.issuedDescription")}
              />
            </div>
            <div className="space-y-2 border-t pt-6">
              <p className="text-sm text-muted-foreground">{t("keys.revokeHint")}</p>
              <ConfirmAction
                action={revokeApiKeyAction}
                hidden={{ id: key.id }}
                label={t("keys.revoke")}
                icon={<Ban aria-hidden />}
                confirmTitle={t("keys.revokeConfirmTitle")}
                confirmBody={t("keys.revokeConfirmBody", { name: key.name })}
                confirmLabel={t("keys.revokeConfirm")}
                destructive
              />
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
