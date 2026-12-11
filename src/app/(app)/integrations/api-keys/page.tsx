import { KeyRound, Plus } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate, formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { unitWhere } from "@/lib/unit-context";
import { requirePermission } from "@/lib/rbac/guards";

import { apiKeyState, StateBadge } from "./_components/state-badge";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/integrations/api-keys";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("hubAdmin"))("keys.title") };
}

export default async function ApiKeysPage({ searchParams }: Props) {
  await requirePermission("integrations.manage");
  const [raw, t, tSystem, tu, locale] = await Promise.all([searchParams, getTranslations("hubAdmin"), getTranslations("system"), getTranslations("units"), getLocale()]);

  // Explicit select: the key hash never leaves the database layer. Keys of the units in scope only.
  const keys = await getDb().apiKey.findMany({
    where: await unitWhere(),
    select: {
      id: true, name: true, system: true, businessUnit: { select: { code: true } }, keyPrefix: true, scopes: true, isActive: true, rateLimitPerMinute: true,
      expiresAt: true, revokedAt: true, lastUsedAt: true, lastUsedIp: true,
    },
    orderBy: [{ createdAt: "desc" }],
    take: 500,
  });
  const now = new Date();

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("keys.title")}
        description={t("keys.description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            <Link href={`${BASE}/new`}>
              <Plus aria-hidden />
              {t("keys.new")}
            </Link>
          </Button>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        {keys.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title={t("keys.empty")}
            description={t("keys.emptyHint")}
            action={
              <Button asChild>
                <Link href={`${BASE}/new`}>
                  <Plus aria-hidden />
                  {t("keys.new")}
                </Link>
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("keys.columns.name")}</TableHead>
                <TableHead>{tu("unit")}</TableHead>
                <TableHead>{t("keys.columns.system")}</TableHead>
                <TableHead>{t("keys.columns.prefix")}</TableHead>
                <TableHead>{t("keys.columns.scopes")}</TableHead>
                <TableHead className="text-right">{t("keys.columns.rate")}</TableHead>
                <TableHead>{t("keys.columns.expires")}</TableHead>
                <TableHead>{t("keys.columns.lastUsed")}</TableHead>
                <TableHead>{t("keys.columns.state")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <Link href={`${BASE}/${key.id}`} className="font-medium text-primary hover:underline">
                      {key.name}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{key.businessUnit.code}</TableCell>
                  <TableCell>{tSystem(key.system)}</TableCell>
                  <TableCell className="font-mono text-xs">{key.keyPrefix}</TableCell>
                  <TableCell className="align-top">
                    <details className="group">
                      <summary className="min-h-8 cursor-pointer rounded-sm py-1 text-sm marker:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
                        {t("keys.scopeCount", { count: key.scopes.length })}
                      </summary>
                      <ul className="mt-1 space-y-0.5 pb-2 font-mono text-xs text-muted-foreground">
                        {key.scopes.map((scope) => (
                          <li key={scope}>{scope}</li>
                        ))}
                      </ul>
                    </details>
                  </TableCell>
                  <TableCell className="tabular text-right">{t("keys.ratePerMinute", { count: key.rateLimitPerMinute })}</TableCell>
                  <TableCell className="text-muted-foreground">{key.expiresAt ? formatDate(key.expiresAt, locale) : t("keys.never")}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {key.lastUsedAt ? (
                      <>
                        <span className="block">{formatDateTime(key.lastUsedAt, locale)}</span>
                        {key.lastUsedIp && <span className="block font-mono text-xs">{key.lastUsedIp}</span>}
                      </>
                    ) : (
                      t("keys.neverUsed")
                    )}
                  </TableCell>
                  <TableCell>
                    <StateBadge state={apiKeyState(key, now)} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("keys.help.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>{t("keys.help.intro")}</p>
          <pre className="overflow-x-auto rounded-lg border bg-muted px-4 py-3 font-mono text-xs"><code>Authorization: Bearer &lt;key&gt;</code></pre>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>{t("keys.help.alternative")}</li>
            <li>{t("keys.help.notInUrl")}</li>
            <li>{t("keys.help.shownOnce")}</li>
            <li>{t("keys.help.rotate")}</li>
            <li>{t("keys.help.status")}</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
