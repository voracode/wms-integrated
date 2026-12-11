import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Image from "next/image";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/print/print-button";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.transfers.document"))("title") };
}

/**
 * The paper that travels with the goods, issued by the sending company: a delivery note for a move inside one unit, an
 * invoice and delivery note for a sale to another unit (with the transfer prices). A4; when printing everything but the
 * document disappears and it prints dark on white.
 */
const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
  aside, header, a[href="#main"], [data-print="hide"] { display: none !important; }
  html, body { background: Canvas !important; color: CanvasText !important; }
  main { padding: 0 !important; }
  #transfer-document { max-width: none !important; margin: 0 !important; border: 0 !important; padding: 0 !important; box-shadow: none !important; }
}
#transfer-document { color-scheme: light; background: Canvas; color: CanvasText; }
#transfer-document * { border-color: color-mix(in srgb, CanvasText 25%, transparent); }
`;

export default async function TransferDocumentPage({ params }: Props) {
  const session = await requirePermission("inventory.transfer.manage");
  const [{ id }, t, locale] = await Promise.all([params, getTranslations("inventory.transfers.document"), getLocale()]);
  if (!isUuid(id)) notFound();

  const company = { select: { code: true, name: true, legalName: true, taxId: true, logoUrl: true } } as const;
  const place = { select: { code: true, name: true, addressLine1: true, city: true, country: true } } as const;
  const transfer = await getDb().stockTransfer.findUnique({
    where: { id },
    include: {
      fromWarehouse: place,
      toWarehouse: place,
      fromBusinessUnit: company,
      toBusinessUnit: company,
      lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true, name: true, baseUom: true } }, batch: { select: { batchNo: true, isDefault: true, expiryDate: true } } } },
    },
  });
  if (!transfer || !(hasWarehouseAccess(session.user, transfer.fromWarehouseId) || hasWarehouseAccess(session.user, transfer.toWarehouseId))) notFound();
  // Nothing to print for a draft or a cancelled transfer.
  if (transfer.status === "DRAFT" || transfer.status === "CANCELLED") notFound();

  const interUnit = transfer.kind === "INTER_UNIT";
  const shipped = !!transfer.shippedAt;
  const priced = interUnit && transfer.lines.some((l) => l.lineValue);
  const qtyOf = (l: (typeof transfer.lines)[number]) => (shipped ? l.qtyShipped : l.qtyRequested);
  const totalQty = transfer.lines.reduce((s, l) => s + qtyOf(l).toNumber(), 0);
  const totalValue = transfer.lines.reduce((s, l) => s + (l.lineValue?.toNumber() ?? 0), 0);
  const title = interUnit ? t("interUnitTitle") : t("deliveryNote");
  const issuer = transfer.fromBusinessUnit;
  const address = (w: typeof transfer.fromWarehouse) => [w.addressLine1, w.city, w.country].filter(Boolean).join(", ");

  const party = (label: string, unit: typeof issuer, warehouse: typeof transfer.fromWarehouse) => (
    <div className="space-y-0.5 rounded-lg border p-4 text-sm">
      <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className="font-semibold">{unit.legalName}</p>
      {unit.taxId && <p className="text-xs">{t("taxId", { taxId: unit.taxId })}</p>}
      <p className="pt-1">
        <span className="font-mono">{warehouse.code}</span> · {warehouse.name}
      </p>
      {address(warehouse) && <p className="text-xs">{address(warehouse)}</p>}
    </div>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <style>{PRINT_CSS}</style>
      <div data-print="hide" className="space-y-4">
        <PageHeader title={<span className="font-mono">{transfer.transferNumber}</span>} description={title} back={{ href: `/inventory/transfers/${transfer.id}`, label: t("back") }} />
        <div className="flex flex-wrap items-center gap-3">
          <PrintButton label={t("print")} />
          {!shipped && <p className="text-sm text-muted-foreground">{t("notShippedYet")}</p>}
        </div>
      </div>

      <article id="transfer-document" aria-label={title} className="space-y-6 rounded-xl border p-8 text-sm shadow-sm">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b pb-5">
          <div className="flex items-center gap-4">
            {issuer.logoUrl && <Image src={issuer.logoUrl} alt="" width={56} height={56} className="size-14 max-w-none rounded-md bg-black object-contain" />}
            <div>
              <p className="text-lg font-bold">{issuer.legalName}</p>
              {issuer.taxId && <p className="text-xs">{t("taxId", { taxId: issuer.taxId })}</p>}
            </div>
          </div>
          <div className="sm:text-right print:text-right">
            <p className="text-xl font-black tracking-tight uppercase">{title}</p>
            <p className="font-mono text-base font-semibold">{transfer.transferNumber}</p>
            <p className="text-xs">{t("date", { date: formatDate(transfer.shippedAt ?? transfer.approvedAt ?? transfer.createdAt, locale) })}</p>
          </div>
        </header>

        <section className="grid gap-4 sm:grid-cols-2 print:grid-cols-2">
          {party(t("from"), transfer.fromBusinessUnit, transfer.fromWarehouse)}
          {party(interUnit ? t("billTo") : t("to"), transfer.toBusinessUnit, transfer.toWarehouse)}
        </section>

        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b-2 text-left text-xs uppercase">
              <th className="py-2 pr-2 font-semibold">#</th>
              <th className="py-2 pr-2 font-semibold">{t("columns.item")}</th>
              <th className="py-2 pr-2 font-semibold">{t("columns.batch")}</th>
              <th className="py-2 pr-2 text-right font-semibold">{t("columns.qty")}</th>
              {priced && <th className="py-2 pr-2 text-right font-semibold">{t("columns.unitPrice")}</th>}
              {priced && <th className="py-2 text-right font-semibold">{t("columns.amount")}</th>}
            </tr>
          </thead>
          <tbody>
            {transfer.lines.map((line, i) => (
              <tr key={line.id} className="border-b align-top">
                <td className="py-2 pr-2 tabular-nums">{i + 1}</td>
                <td className="py-2 pr-2">
                  <span className="font-mono font-medium">{line.sku.code}</span>
                  <span className="block text-xs">{line.sku.name}</span>
                </td>
                <td className="py-2 pr-2 font-mono text-xs">
                  {line.batch.isDefault ? "—" : line.batch.batchNo}
                  {!line.batch.isDefault && line.batch.expiryDate && <span className="block font-sans">{t("expires", { date: formatDate(line.batch.expiryDate, locale) })}</span>}
                </td>
                <td className="py-2 pr-2 text-right tabular-nums">
                  {formatQuantity(qtyOf(line).toString(), locale)} {line.sku.baseUom}
                </td>
                {priced && <td className="py-2 pr-2 text-right tabular-nums">{line.unitPrice ? formatUnitCost(line.unitPrice) : "—"}</td>}
                {priced && <td className="py-2 text-right tabular-nums">{line.lineValue ? formatUSD(line.lineValue) : "—"}</td>}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 font-semibold">
              <td colSpan={3} className="py-2 pr-2">{t("total")}</td>
              <td className="py-2 pr-2 text-right tabular-nums">{formatQuantity(totalQty, locale)}</td>
              {priced && <td />}
              {priced && <td className="py-2 text-right tabular-nums">{formatUSD(totalValue)}</td>}
            </tr>
          </tfoot>
        </table>

        {interUnit && (
          <p className="text-xs">
            {priced ? t("pricingNote", { markup: transfer.markupPercent.toString() }) : t("pricedWhenShipped", { markup: transfer.markupPercent.toString() })}
          </p>
        )}
        {transfer.notes && <p className="text-xs">{t("notes", { notes: transfer.notes })}</p>}

        <section className="grid grid-cols-2 gap-8 pt-10">
          {[t("shippedBy"), t("receivedBy")].map((label) => (
            <div key={label} className="space-y-1">
              <div className="h-14 border-b" />
              <p className="text-xs">{label}</p>
              <p className="text-[10px] text-muted-foreground">{t("signHint")}</p>
            </div>
          ))}
        </section>
      </article>
    </div>
  );
}
