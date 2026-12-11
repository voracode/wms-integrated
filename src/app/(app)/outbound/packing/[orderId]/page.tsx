import { CheckCircle2, PackageOpen, Tag, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionForm, Field } from "@/components/forms/action-form";
import { EnterAdvances } from "@/components/forms/enter-advances";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { lineNeed } from "@/lib/outbound/orders";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { PriorityBadge } from "../../_components/priority-badge";
import { SlaIndicator } from "../../_components/sla-indicator";
import { getAtRiskMinutes } from "../../_lib/sla";
import { closePackageAction, discardPackageAction, openPackageAction } from "../actions";
import { PackStation, type CartonItem, type StationLine } from "./pack-station";

type Props = { params: Promise<{ orderId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.packing"))("stationTitle") };
}

export default async function PackStationPage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.pack");
  const [{ orderId }, raw, t, locale, atRiskMinutes] = await Promise.all([params, searchParams, getTranslations("outbound.packing"), getLocale(), getAtRiskMinutes()]);
  if (!isUuid(orderId)) notFound();

  const order = await getDb().salesOrder.findUnique({
    where: { id: orderId },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true, name: true } } } },
      packages: {
        orderBy: { createdAt: "asc" },
        include: { items: { orderBy: { createdAt: "asc" }, include: { sku: { select: { code: true, name: true } }, serialNumber: { select: { serialNo: true } } } } },
      },
    },
  });
  if (!order || !hasWarehouseAccess(session.user, order.warehouseId)) notFound();

  const canShip = can(session.user.role, "outbound.ship");
  const now = new Date();
  const status = order.status;
  const ready = status === "PICKED" || status === "PACKING";
  const open = order.packages.find((p) => p.status === "OPEN");
  const closed = order.packages.filter((p) => p.status !== "OPEN");
  const fmt = (v: { toString(): string }) => formatQuantity(v.toString(), locale);

  const lines: StationLine[] = order.lines.map((l) => ({
    id: l.id,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    need: lineNeed(l).toNumber(),
    picked: l.qtyPicked.toNumber(),
    packed: l.qtyPacked.toNumber(),
  }));
  const items: CartonItem[] = (open?.items ?? []).map((i) => ({ id: i.id, skuCode: i.sku.code, skuName: i.sku.name, qty: i.qty.toNumber(), serialNo: i.serialNumber?.serialNo ?? null }));
  const unpacked = lines.some((l) => l.packed < l.need);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title={<span className="font-mono">{order.orderNumber}</span>}
        description={`${order.customerName} · ${order.shipToCity ?? order.shipToLine1}`}
        back={{ href: "/outbound/packing", label: t("title") }}
        actions={
          <>
            <StatusBadge status={status} className="h-8 px-3 text-sm" />
            <PriorityBadge priority={order.priority} className="h-8 px-3 text-sm" />
            <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={status} shippedAt={order.shippedAt} className="h-8 px-3 text-sm" />
          </>
        }
      />
      <Notice searchParams={raw} />

      {status === "PACKED" && (
        <div role="status" className="space-y-4 rounded-xl border border-success/30 bg-success/10 p-6 text-center">
          <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden />
          <div className="space-y-1">
            <p className="text-lg font-semibold">{t("packedTitle")}</p>
            <p className="text-sm text-muted-foreground">{canShip ? t("packedHint") : t("packedHintNoShip")}</p>
          </div>
          {canShip && (
            <Button asChild size="lg" className="h-14 w-full text-base sm:w-auto">
              <Link href="/outbound/shipping">
                <Tag className="size-5" aria-hidden />
                {t("createLabel")}
              </Link>
            </Button>
          )}
        </div>
      )}

      {!ready && status !== "PACKED" && <p className="rounded-xl border bg-card p-5 text-center text-sm text-muted-foreground">{t("notReady")}</p>}

      {ready && !open && (
        <Card className="items-center gap-4 py-8 text-center">
          <CardContent className="w-full max-w-md space-y-4">
            <p className="text-sm text-muted-foreground">{unpacked ? t("noOpenCarton") : t("nothingLeft")}</p>
            {unpacked && (
              <form action={openPackageAction}>
                <input type="hidden" name="orderId" value={order.id} />
                <Button type="submit" size="lg" className="h-14 w-full text-base">
                  <PackageOpen className="size-5" aria-hidden />
                  {t("openCarton", { carton: String(closed.length + 1) })}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      )}

      {ready && !open && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("station.progressTitle")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead className="text-right">{t("columns.picked")}</TableHead>
                <TableHead className="text-right">{t("columns.packed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell>
                    <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
                  </TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(line.picked, locale)}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(line.packed, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {ready && open && (
        <>
          <PackStation key={open.id} packageId={open.id} packageNumber={open.packageNumber} lines={lines} items={items} locale={locale} />

          <ActionForm action={closePackageAction} hidden={{ packageId: open.id }} submitLabel={t("closeCarton")}>
            <EnterAdvances><Card>
              <CardHeader>
                <CardTitle className="text-base">{t("closeTitle")}</CardTitle>
                <p className="text-sm text-muted-foreground">{t("closeHint")}</p>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-4">
                <Field name="weightKg" label={t("weightKg")} inputMode="decimal" autoComplete="off" className="text-right" />
                <Field name="lengthCm" label={t("lengthCm")} inputMode="decimal" autoComplete="off" className="text-right" />
                <Field name="widthCm" label={t("widthCm")} inputMode="decimal" autoComplete="off" className="text-right" />
                <Field name="heightCm" label={t("heightCm")} inputMode="decimal" autoComplete="off" className="text-right" />
              </CardContent>
            </Card></EnterAdvances>
          </ActionForm>

          <form action={discardPackageAction} className="flex justify-end">
            <input type="hidden" name="packageId" value={open.id} />
            <Button type="submit" variant="ghost" className="min-h-11 text-destructive hover:text-destructive">
              <Trash2 aria-hidden />
              {t("discardCarton")}
            </Button>
          </form>
        </>
      )}

      {closed.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("closedTitle")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.carton")}</TableHead>
                <TableHead className="text-right">{t("columns.units")}</TableHead>
                <TableHead className="text-right">{t("columns.weight")}</TableHead>
                <TableHead>{t("columns.size")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {closed.map((pkg) => (
                <TableRow key={pkg.id}>
                  <TableCell className="font-mono text-xs font-medium">{pkg.packageNumber}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(pkg.items.reduce((s, i) => s + i.qty.toNumber(), 0), locale)}</TableCell>
                  <TableCell className="tabular text-right">{pkg.weightKg ? `${fmt(pkg.weightKg)} kg` : "—"}</TableCell>
                  <TableCell className="tabular text-sm">{pkg.lengthCm && pkg.widthCm && pkg.heightCm ? `${fmt(pkg.lengthCm)} × ${fmt(pkg.widthCm)} × ${fmt(pkg.heightCm)} cm` : "—"}</TableCell>
                  <TableCell>
                    <StatusBadge status={pkg.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
