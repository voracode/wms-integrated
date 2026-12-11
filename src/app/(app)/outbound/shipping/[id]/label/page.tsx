import { Ban } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { code39Layout, type Code39Layout } from "@/lib/barcode";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { cancelShipmentAction } from "../../actions";
import { PrintButton } from "./print-button";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.label"))("title") };
}

/**
 * A6 portrait on paper. On screen the label is a preview; when printing, everything except the label disappears
 * (sidebar, top bar, page header, the toolbar) and the browser is told to use an A6 page without margins. The label
 * always prints dark on white, whatever the theme, because that is what a scanner reads.
 */
const PRINT_CSS = `
@page { size: 105mm 148mm; margin: 0; }
@media print {
  aside, header, a[href="#main"], [data-print="hide"] { display: none !important; }
  html, body { background: Canvas !important; color: CanvasText !important; }
  main { padding: 0 !important; }
  #shipping-label { width: 105mm !important; height: 148mm !important; max-width: none !important; margin: 0 !important; border: 0 !important; break-inside: avoid; }
}
#shipping-label { color-scheme: light; background: Canvas; color: CanvasText; border-color: CanvasText; }
#shipping-label * { border-color: CanvasText; }
`;

/** The barcode geometry, or null when the AWB holds a character Code 39 cannot draw (the number is still printed). */
function barcodeFor(awb: string): Code39Layout | null {
  try {
    return code39Layout(awb.toUpperCase(), { moduleWidth: 2, height: 70, quietZone: 10 });
  } catch {
    return null;
  }
}

export default async function LabelPage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.ship");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("outbound.label"), getLocale()]);
  if (!isUuid(id)) notFound();

  const shipment = await getDb().shipment.findUnique({
    where: { id },
    include: {
      courier: { select: { code: true, name: true } },
      warehouse: { select: { code: true, name: true, addressLine1: true, city: true, country: true, businessUnit: { select: { legalName: true } } } },
      salesOrder: {
        select: {
          id: true, orderNumber: true, externalOrderId: true, shipToName: true, shipToPhone: true, shipToLine1: true, shipToLine2: true,
          shipToCity: true, shipToMunicipality: true, shipToPostalCode: true, shipToCountry: true,
        },
      },
      manifest: { select: { id: true, manifestNumber: true } },
      _count: { select: { packages: true } },
    },
  });
  if (!shipment || !hasWarehouseAccess(session.user, shipment.warehouseId)) notFound();

  const order = shipment.salesOrder;
  const awb = shipment.awbNumber;
  const printable = !!awb && shipment.status !== "CANCELLED";
  const bars = awb ? barcodeFor(awb) : null;
  const toLines = [order.shipToLine1, order.shipToLine2, [order.shipToPostalCode, order.shipToCity].filter(Boolean).join(" "), order.shipToMunicipality, order.shipToCountry].filter(
    (line): line is string => !!line && line.trim() !== "",
  );
  const fromLine = [shipment.warehouse.addressLine1, shipment.warehouse.city].filter(Boolean).join(", ");

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <style>{PRINT_CSS}</style>

      <PageHeader
        title={<span className="font-mono">{awb ?? shipment.shipmentNumber}</span>}
        description={`${shipment.shipmentNumber} · ${order.orderNumber}`}
        back={{ href: "/outbound/shipping", label: t("back") }}
        actions={<StatusBadge status={shipment.status} className="h-8 px-3 text-sm" />}
      />

      <div data-print="hide">
        <Notice searchParams={raw} />
      </div>

      {!printable && <p data-print="hide" className="rounded-xl border bg-card p-5 text-center text-sm text-muted-foreground">{t("withdrawn")}</p>}

      {printable && (
        <div data-print="hide" className="flex flex-wrap items-center gap-3">
          <PrintButton />
          {shipment.status === "LABEL_CREATED" && (
            <form action={cancelShipmentAction}>
              <input type="hidden" name="id" value={shipment.id} />
              <Button type="submit" variant="ghost" className="h-12 text-destructive hover:text-destructive">
                <Ban aria-hidden />
                {t("withdraw")}
              </Button>
            </form>
          )}
          {shipment.status !== "LABEL_CREATED" && shipment.manifest && (
            <p className="text-sm text-muted-foreground">
              {t("onManifest")}{" "}
              <Link href={`/outbound/manifests/${shipment.manifest.id}`} className="font-mono text-primary hover:underline">
                {shipment.manifest.manifestNumber}
              </Link>
            </p>
          )}
          {shipment.status === "LABEL_CREATED" && <p className="basis-full text-xs text-muted-foreground">{t("withdrawHint")}</p>}
        </div>
      )}

      {printable && awb && (
        <article id="shipping-label" aria-label={t("labelFor", { awb })} className="mx-auto flex h-[148mm] w-[105mm] max-w-full flex-col overflow-hidden border-2 text-sm">
          <div className="flex items-start justify-between gap-3 border-b-2 p-3">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-wide uppercase">{t("courier")}</p>
              <p className="truncate text-2xl leading-tight font-black">{shipment.courier.name}</p>
              {shipment.serviceLevel && <p className="text-sm font-semibold">{shipment.serviceLevel}</p>}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] font-semibold tracking-wide uppercase">{t("parcels")}</p>
              <p className="text-2xl leading-tight font-black tabular-nums">{shipment._count.packages}</p>
              {shipment.weightKg && <p className="text-sm font-semibold tabular-nums">{formatQuantity(shipment.weightKg.toString(), locale)} kg</p>}
            </div>
          </div>

          <div className="flex-1 space-y-0.5 border-b-2 p-3">
            <p className="text-[10px] font-semibold tracking-wide uppercase">{t("shipTo")}</p>
            <p className="text-xl leading-tight font-black break-words">{order.shipToName}</p>
            {toLines.map((line) => (
              <p key={line} className="text-base leading-snug break-words">
                {line}
              </p>
            ))}
            {order.shipToPhone && <p className="pt-1 text-base font-semibold tabular-nums">{order.shipToPhone}</p>}
          </div>

          <div className="space-y-0.5 border-b p-3 text-xs">
            <p className="text-[10px] font-semibold tracking-wide uppercase">{t("from")}</p>
            <p className="font-semibold">{shipment.warehouse.businessUnit.legalName}</p>
            <p>{shipment.warehouse.name}</p>
            {fromLine && <p>{fromLine}</p>}
          </div>

          <div className="grid grid-cols-2 gap-2 border-b p-3 text-xs">
            <div>
              <p className="text-[10px] font-semibold tracking-wide uppercase">{t("order")}</p>
              <p className="font-mono font-bold">{order.orderNumber}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-semibold tracking-wide uppercase">{t("reference")}</p>
              <p className="font-mono font-bold break-all">{order.externalOrderId}</p>
            </div>
          </div>

          <div className="p-3 text-center">
            {bars ? (
              <svg viewBox={`0 0 ${bars.width} ${bars.height}`} className="mx-auto h-16 w-full" preserveAspectRatio="none" role="img" aria-label={awb} fill="currentColor">
                <title>{awb}</title>
                {bars.bars.map((bar) => (
                  <rect key={bar.x} x={bar.x} y={0} width={bar.width} height={bars.height} />
                ))}
              </svg>
            ) : null}
            <p className="mt-1 font-mono text-lg font-black tracking-wider break-all">{awb}</p>
          </div>
        </article>
      )}
    </div>
  );
}
