import { Lock, RotateCcw, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { closeManifestAction, discardManifestAction, reopenManifestAction } from "../actions";
import { HandoverForm, type ExpectedParcel } from "./handover-form";
import { ManifestScan, type ManifestParcel } from "./manifest-scan";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.manifests"))("detailTitle") };
}

export default async function ManifestPage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.ship");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("outbound.manifests"), getLocale()]);
  if (!isUuid(id)) notFound();

  const manifest = await getDb().dispatchManifest.findUnique({
    where: { id },
    include: {
      courier: { select: { code: true, name: true } },
      warehouse: { select: { code: true, name: true } },
      createdBy: { select: { name: true } },
      handedOverBy: { select: { name: true } },
      shipments: {
        orderBy: [{ awbNumber: "asc" }, { id: "asc" }],
        include: {
          salesOrder: { select: { id: true, orderNumber: true, shipToName: true, shipToCity: true, shipToLine1: true } },
          _count: { select: { packages: true } },
        },
      },
    },
  });
  if (!manifest || !hasWarehouseAccess(session.user, manifest.warehouseId)) notFound();

  const status = manifest.status;
  const destination = (shipment: (typeof manifest.shipments)[number]) => `${shipment.salesOrder.shipToName}, ${shipment.salesOrder.shipToCity ?? shipment.salesOrder.shipToLine1}`;

  const parcels: ManifestParcel[] = manifest.shipments.map((s) => ({
    shipmentId: s.id,
    awb: s.awbNumber ?? s.shipmentNumber,
    shipmentNumber: s.shipmentNumber,
    orderNumber: s.salesOrder.orderNumber,
    destination: destination(s),
    parcels: s._count.packages,
  }));
  const expected: ExpectedParcel[] = parcels.map((p) => ({ shipmentId: p.shipmentId, awb: p.awb, shipmentNumber: p.shipmentNumber, orderNumber: p.orderNumber, destination: p.destination }));
  const weight = manifest.shipments.reduce((sum, s) => sum + (s.weightKg?.toNumber() ?? 0), 0);
  const cartons = manifest.shipments.reduce((sum, s) => sum + s._count.packages, 0);

  const facts: [string, React.ReactNode][] = [
    [t("warehouse"), `${manifest.warehouse.code} — ${manifest.warehouse.name}`],
    [t("courier"), manifest.courier.name],
    [t("facts.parcels"), String(manifest.shipments.length)],
    [t("facts.cartons"), String(cartons)],
    [t("facts.weight"), weight > 0 ? `${formatQuantity(weight, locale)} kg` : "—"],
    [t("facts.createdBy"), manifest.createdBy?.name ?? "—"],
    [t("columns.created"), formatDateTime(manifest.createdAt, locale)],
    [t("facts.closed"), manifest.closedAt ? formatDateTime(manifest.closedAt, locale) : "—"],
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title={<span className="font-mono">{manifest.manifestNumber}</span>}
        description={`${manifest.courier.name} · ${manifest.warehouse.name}`}
        back={{ href: "/outbound/manifests", label: t("title") }}
        actions={<StatusBadge status={status} className="h-8 px-3 text-sm" />}
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      {status === "OPEN" && (
        <>
          <ManifestScan manifestId={manifest.id} parcels={parcels} />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <p className="max-w-md text-sm text-muted-foreground">{manifest.shipments.length > 0 ? t("closeHint") : t("emptyManifestHint")}</p>
            <div className="flex flex-wrap items-center gap-2">
              {manifest.shipments.length === 0 && (
                <form action={discardManifestAction}>
                  <input type="hidden" name="id" value={manifest.id} />
                  <Button type="submit" variant="ghost" className="min-h-11 text-destructive hover:text-destructive">
                    <Trash2 aria-hidden />
                    {t("discard")}
                  </Button>
                </form>
              )}
              {manifest.shipments.length > 0 && (
                <form action={closeManifestAction}>
                  <input type="hidden" name="id" value={manifest.id} />
                  <Button type="submit" size="lg" className="min-h-12">
                    <Lock aria-hidden />
                    {t("close")}
                  </Button>
                </form>
              )}
            </div>
          </div>
        </>
      )}

      {status === "CLOSED" && (
        <>
          <p className="rounded-xl border border-info/30 bg-info/10 px-4 py-3 text-sm text-info">{t("handover.intro")}</p>
          <HandoverForm manifestId={manifest.id} courierName={manifest.courier.name} expected={expected} />
          <form action={reopenManifestAction} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <input type="hidden" name="id" value={manifest.id} />
            <p className="max-w-md text-sm text-muted-foreground">{t("reopenHint")}</p>
            <Button type="submit" variant="outline" className="min-h-11">
              <RotateCcw aria-hidden />
              {t("reopen")}
            </Button>
          </form>
        </>
      )}

      {status === "HANDED_OVER" && (
        <>
          <Card className="gap-4 py-5">
            <CardHeader className="px-5">
              <CardTitle className="text-base">{t("summary.title")}</CardTitle>
            </CardHeader>
            <dl className="grid gap-x-8 gap-y-3 px-5 sm:grid-cols-2">
              {(
                [
                  [t("summary.handedOverAt"), manifest.handedOverAt ? formatDateTime(manifest.handedOverAt, locale) : "—"],
                  [t("summary.handedOverBy"), manifest.handedOverBy?.name ?? "—"],
                  [t("handover.driverName"), manifest.driverName ?? "—"],
                  [t("handover.vehiclePlate"), manifest.vehiclePlate ?? "—"],
                  [t("summary.receivedBy"), manifest.receivedByName ?? "—"],
                ] as [string, string][]
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 text-sm font-medium">{value}</dd>
                </div>
              ))}
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">{t("summary.signature")}</dt>
                <dd className="mt-1">
                  {manifest.signatureData ? (
                    <Image src={manifest.signatureData} alt={t("summary.signatureAlt", { name: manifest.receivedByName ?? "" })} width={300} height={100} unoptimized className="h-auto w-full max-w-sm rounded-lg border" />
                  ) : (
                    <span className="text-sm text-muted-foreground">{t("summary.unsigned")}</span>
                  )}
                </dd>
              </div>
            </dl>
          </Card>

          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b py-4">
              <CardTitle className="text-base">{t("summary.parcels", { count: manifest.shipments.length })}</CardTitle>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.awb")}</TableHead>
                  <TableHead>{t("columns.order")}</TableHead>
                  <TableHead>{t("columns.destination")}</TableHead>
                  <TableHead className="text-right">{t("columns.cartons")}</TableHead>
                  <TableHead>{t("columns.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {manifest.shipments.map((shipment) => (
                  <TableRow key={shipment.id}>
                    <TableCell className="font-mono text-xs font-semibold">{shipment.awbNumber ?? "—"}</TableCell>
                    <TableCell>
                      <Link href={`/outbound/orders/${shipment.salesOrder.id}`} className="font-mono text-xs text-primary hover:underline">
                        {shipment.salesOrder.orderNumber}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-sm">{destination(shipment)}</TableCell>
                    <TableCell className="tabular text-right">{shipment._count.packages}</TableCell>
                    <TableCell>
                      <StatusBadge status={shipment.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
