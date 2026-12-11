import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Image from "next/image";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/print/print-button";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.po.document"))("title") };
}

/**
 * The purchase order as sent to the supplier, issued by the unit that buys: its logo, legal name and tax number, the
 * warehouse to deliver to, and the ordered lines with prices. A4; when printing everything but the document disappears.
 */
const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
  aside, header, a[href="#main"], [data-print="hide"] { display: none !important; }
  html, body { background: Canvas !important; color: CanvasText !important; }
  main { padding: 0 !important; }
  #po-document { max-width: none !important; margin: 0 !important; border: 0 !important; padding: 0 !important; box-shadow: none !important; }
}
#po-document { color-scheme: light; background: Canvas; color: CanvasText; }
#po-document * { border-color: color-mix(in srgb, CanvasText 25%, transparent); }
`;

export default async function PurchaseOrderDocumentPage({ params }: Props) {
  const session = await requirePermission("inbound.view");
  const [{ id }, t, locale] = await Promise.all([params, getTranslations("inbound.po.document"), getLocale()]);
  if (!isUuid(id)) notFound();

  const po = await getDb().purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: { select: { code: true, name: true, contactName: true, email: true, phone: true, addressLine1: true, city: true, country: true, taxId: true, paymentTermsDays: true } },
      warehouse: {
        select: {
          code: true, name: true, addressLine1: true, city: true, country: true,
          businessUnit: { select: { code: true, name: true, legalName: true, taxId: true, logoUrl: true } },
        },
      },
      lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true, name: true, baseUom: true } } } },
    },
  });
  if (!po || !hasWarehouseAccess(session.user, po.warehouseId)) notFound();
  if (po.status === "CANCELLED") notFound();

  const buyer = po.warehouse.businessUnit;
  const total = po.lines.reduce((s, l) => s + l.qtyOrdered.mul(l.unitCost).toNumber(), 0);
  const qty = po.lines.reduce((s, l) => s + l.qtyOrdered.toNumber(), 0);
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(", ");

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <style>{PRINT_CSS}</style>
      <div data-print="hide" className="space-y-4">
        <PageHeader title={<span className="font-mono">{po.poNumber}</span>} description={t("title")} back={{ href: `/inbound/purchase-orders/${po.id}`, label: t("back") }} />
        <div className="flex flex-wrap items-center gap-3">
          <PrintButton label={t("print")} />
          {po.status === "DRAFT" && <p className="text-sm text-muted-foreground">{t("draftNote")}</p>}
        </div>
      </div>

      <article id="po-document" aria-label={t("title")} className="space-y-6 rounded-xl border p-8 text-sm shadow-sm">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b pb-5">
          <div className="flex items-center gap-4">
            {buyer.logoUrl && <Image src={buyer.logoUrl} alt="" width={56} height={56} className="size-14 max-w-none rounded-md bg-black object-contain" />}
            <div>
              <p className="text-lg font-bold">{buyer.legalName}</p>
              {buyer.taxId && <p className="text-xs">{t("taxId", { taxId: buyer.taxId })}</p>}
            </div>
          </div>
          <div className="sm:text-right print:text-right">
            <p className="text-xl font-black tracking-tight uppercase">{t("title")}</p>
            <p className="font-mono text-base font-semibold">{po.poNumber}</p>
            <p className="text-xs">{t("date", { date: formatDateOnlyDisplay(po.orderDate, locale) })}</p>
            {po.expectedDate && <p className="text-xs">{t("expected", { date: formatDateOnlyDisplay(po.expectedDate, locale) })}</p>}
          </div>
        </header>

        <section className="grid gap-4 sm:grid-cols-2 print:grid-cols-2">
          <div className="space-y-0.5 rounded-lg border p-4">
            <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{t("supplier")}</p>
            <p className="font-semibold">{po.supplier.name}</p>
            {po.supplier.taxId && <p className="text-xs">{t("taxId", { taxId: po.supplier.taxId })}</p>}
            {join(po.supplier.addressLine1, po.supplier.city, po.supplier.country) && <p className="text-xs">{join(po.supplier.addressLine1, po.supplier.city, po.supplier.country)}</p>}
            {(po.supplier.contactName || po.supplier.email || po.supplier.phone) && (
              <p className="pt-1 text-xs">{join(po.supplier.contactName, po.supplier.email, po.supplier.phone)}</p>
            )}
          </div>
          <div className="space-y-0.5 rounded-lg border p-4">
            <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{t("deliverTo")}</p>
            <p className="font-semibold">{buyer.legalName}</p>
            <p>
              <span className="font-mono">{po.warehouse.code}</span> · {po.warehouse.name}
            </p>
            {join(po.warehouse.addressLine1, po.warehouse.city, po.warehouse.country) && <p className="text-xs">{join(po.warehouse.addressLine1, po.warehouse.city, po.warehouse.country)}</p>}
          </div>
        </section>

        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b-2 text-left text-xs uppercase">
              <th className="py-2 pr-2 font-semibold">#</th>
              <th className="py-2 pr-2 font-semibold">{t("columns.item")}</th>
              <th className="py-2 pr-2 text-right font-semibold">{t("columns.qty")}</th>
              <th className="py-2 pr-2 text-right font-semibold">{t("columns.unitPrice")}</th>
              <th className="py-2 text-right font-semibold">{t("columns.amount")}</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((line, i) => (
              <tr key={line.id} className="border-b align-top">
                <td className="py-2 pr-2 tabular-nums">{i + 1}</td>
                <td className="py-2 pr-2">
                  <span className="font-mono font-medium">{line.sku.code}</span>
                  <span className="block text-xs">{line.sku.name}</span>
                </td>
                <td className="py-2 pr-2 text-right tabular-nums">
                  {formatQuantity(line.qtyOrdered.toString(), locale)} {line.sku.baseUom}
                </td>
                <td className="py-2 pr-2 text-right tabular-nums">{formatUnitCost(line.unitCost)}</td>
                <td className="py-2 text-right tabular-nums">{formatUSD(line.qtyOrdered.mul(line.unitCost))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 font-semibold">
              <td colSpan={2} className="py-2 pr-2">{t("total")}</td>
              <td className="py-2 pr-2 text-right tabular-nums">{formatQuantity(qty, locale)}</td>
              <td />
              <td className="py-2 text-right tabular-nums">{formatUSD(total)}</td>
            </tr>
          </tfoot>
        </table>

        <p className="text-xs">{t("terms", { days: po.supplier.paymentTermsDays })}</p>
        {po.notes && <p className="text-xs">{t("notes", { notes: po.notes })}</p>}

        <section className="grid grid-cols-2 gap-8 pt-10">
          {[t("approvedBy"), t("acceptedBy")].map((label) => (
            <div key={label} className="space-y-1">
              <div className="h-14 border-b" />
              <p className="text-xs">{label}</p>
            </div>
          ))}
        </section>
      </article>
    </div>
  );
}
