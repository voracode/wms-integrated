import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionForm, FieldTextarea } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { requireVisibleUnit } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

import { importListingsAction, updateChannelAction } from "../actions";
import { ChannelForm } from "../channel-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const LISTING_LIMIT = 100;

async function load(idParam: string) {
  if (!isUuid(idParam)) notFound();
  const channel = await getDb().salesChannel.findUnique({
    where: { id: idParam },
    include: {
      businessUnit: { select: { code: true, name: true } },
      _count: { select: { orders: true, listings: true } },
      listings: {
        orderBy: { sku: { code: "asc" } },
        take: LISTING_LIMIT,
        select: {
          id: true, externalSku: true, isActive: true, lastPushedQty: true, lastPushedAt: true,
          sku: { select: { id: true, code: true, name: true } },
        },
      },
    },
  });
  if (!channel) notFound();
  await requireVisibleUnit(channel.businessUnitId);
  return channel;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requirePermission("masterdata.view");
  return { title: (await load((await params).id)).name };
}

export default async function ChannelPage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("channels"), getLocale()]);
  const channel = await load(id);
  const canManage = can(session.user.role, "masterdata.manage");

  const stats = [
    { label: t("stats.orders"), value: formatQuantity(channel._count.orders, locale) },
    { label: t("stats.listings"), value: formatQuantity(channel._count.listings, locale) },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={channel.name}
        description={<span className="font-mono">{channel.code}</span>}
        back={{ href: "/master-data/channels", label: t("title") }}
        actions={<StatusBadge status={channel.isActive ? "ACTIVE" : "INACTIVE"} />}
      />
      <Notice searchParams={raw} />

      <dl className="grid grid-cols-2 gap-3">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-xl border bg-card px-4 py-3">
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="tabular mt-1 text-xl font-semibold">{stat.value}</dd>
          </div>
        ))}
      </dl>

      <ChannelForm action={updateChannelAction} channel={channel} unit={channel.businessUnit} readOnly={!canManage} canSetFulfilment={can(session.user.role, "finance.manage")} />

      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("importTitle")}</CardTitle>
            <CardDescription>{t("importHint")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={importListingsAction} hidden={{ id: channel.id }} submitLabel={t("importSubmit")}>
              <FieldTextarea name="listings" label={t("importField")} rows={6} className="font-mono text-xs" hint={t("importFormat")} />
            </ActionForm>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("listingsTitle")}</CardTitle>
          <CardDescription>{channel._count.listings > LISTING_LIMIT ? t("listingsLimited", { shown: LISTING_LIMIT, total: channel._count.listings }) : t("listingsHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          {channel.listings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noListings")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.sku")}</TableHead>
                  <TableHead>{t("columns.externalSku")}</TableHead>
                  <TableHead>{t("columns.listingActive")}</TableHead>
                  <TableHead className="text-right">{t("columns.lastPushedQty")}</TableHead>
                  <TableHead>{t("columns.lastPushedAt")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {channel.listings.map((listing) => (
                  <TableRow key={listing.id}>
                    <TableCell>
                      <Link href={`/master-data/skus/${listing.sku.id}`} className="font-mono font-medium text-primary hover:underline">
                        {listing.sku.code}
                      </Link>
                      <span className="ml-2 text-muted-foreground">{listing.sku.name}</span>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{listing.externalSku}</TableCell>
                    <TableCell>
                      <StatusBadge status={listing.isActive ? "ACTIVE" : "INACTIVE"} />
                    </TableCell>
                    <TableCell className="tabular text-right">{listing.lastPushedQty ? formatQuantity(listing.lastPushedQty.toString(), locale) : "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{listing.lastPushedAt ? formatDateTime(listing.lastPushedAt, locale) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
