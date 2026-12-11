import { Ban, CheckCheck, PackageCheck, Printer, Send } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { daysUntil, formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { startReceivingAction } from "../../receiving/actions";
import { cancelPurchaseOrderAction, closePurchaseOrderAction, releasePurchaseOrderAction } from "../actions";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.po"))("detailTitle") };
}

export default async function PurchaseOrderPage({ params, searchParams }: Props) {
  const session = await requirePermission("inbound.view");
  const [{ id }, raw, t, tc, locale] = await Promise.all([params, searchParams, getTranslations("inbound.po"), getTranslations("common"), getLocale()]);
  if (!isUuid(id)) notFound();

  const po = await getDb().purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, code: true, name: true } },
      warehouse: { select: { code: true, name: true } },
      createdBy: { select: { name: true } },
      lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { id: true, code: true, name: true, baseUom: true } } } },
      goodsReceipts: { orderBy: { createdAt: "desc" }, select: { id: true, grnNumber: true, status: true, receivedAt: true } },
    },
  });
  if (!po || !hasWarehouseAccess(session.user, po.warehouseId)) notFound();

  const role = session.user.role;
  const canManage = can(role, "inbound.po.manage");
  const canReceive = can(role, "inbound.receive");
  const receivable = po.status === "EXPECTED" || po.status === "PARTIALLY_RECEIVED";
  const late = po.expectedDate && receivable ? daysUntil(po.expectedDate) : null;

  const ordered = po.lines.reduce((s, l) => s + l.qtyOrdered.toNumber(), 0);
  const received = po.lines.reduce((s, l) => s + l.qtyReceived.toNumber(), 0);
  const total = po.lines.reduce((s, l) => s.add(l.qtyOrdered.mul(l.unitCost)), po.totalAmount.mul(0));

  const facts: [string, React.ReactNode][] = [
    [t("supplier"), <Link key="s" href={`/master-data/suppliers/${po.supplier.id}`} className="text-primary hover:underline">{po.supplier.name}</Link>],
    [t("warehouse"), `${po.warehouse.code} · ${po.warehouse.name}`],
    [t("columns.ordered"), formatDateOnlyDisplay(po.orderDate, locale)],
    [t("expectedDate"), po.expectedDate ? (
      <span key="e" className={late !== null && late < 0 ? "font-medium text-destructive" : undefined}>
        {formatDateOnlyDisplay(po.expectedDate, locale)}
        {late !== null && late < 0 && ` (${t("overdueDays", { days: -late })})`}
      </span>
    ) : "—"],
    [t("source"), po.source === "ERP" ? `ERP · ${po.externalId ?? ""}` : t("sourceManual")],
    [t("createdBy"), po.createdBy?.name ?? "—"],
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{po.poNumber}</span>}
        description={po.notes ?? undefined}
        back={{ href: "/inbound/purchase-orders", label: t("title") }}
        actions={
          <>
            <StatusBadge status={po.status} className="h-8 px-3 text-sm" />
            {po.status !== "CANCELLED" && (
              <Button asChild variant="outline">
                <Link href={`/inbound/purchase-orders/${po.id}/print`} target="_blank">
                  <Printer aria-hidden />
                  {t("print")}
                </Link>
              </Button>
            )}
            {canReceive && receivable && (
              <form action={startReceivingAction}>
                <input type="hidden" name="purchaseOrderId" value={po.id} />
                <input type="hidden" name="from" value="po" />
                <Button type="submit">
                  <PackageCheck aria-hidden />
                  {t("startReceiving")}
                </Button>
              </form>
            )}
            {canManage && po.status === "DRAFT" && (
              <form action={releasePurchaseOrderAction}>
                <input type="hidden" name="id" value={po.id} />
                <Button type="submit" variant="outline">
                  <Send aria-hidden />
                  {t("release")}
                </Button>
              </form>
            )}
            {canManage && po.status === "PARTIALLY_RECEIVED" && (
              <form action={closePurchaseOrderAction}>
                <input type="hidden" name="id" value={po.id} />
                <Button type="submit" variant="outline">
                  <CheckCheck aria-hidden />
                  {t("close")}
                </Button>
              </form>
            )}
            {canManage && (po.status === "DRAFT" || po.status === "EXPECTED") && (
              <form action={cancelPurchaseOrderAction}>
                <input type="hidden" name="id" value={po.id} />
                <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
                  <Ban aria-hidden />
                  {tc("cancel")}
                </Button>
              </form>
            )}
          </>
        }
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>{t("lineSku")}</TableHead>
              <TableHead className="text-right">{t("lineQty")}</TableHead>
              <TableHead className="text-right">{t("columns.received")}</TableHead>
              <TableHead className="text-right">{t("columns.open")}</TableHead>
              <TableHead className="text-right">{t("lineCost")}</TableHead>
              <TableHead className="text-right">{t("columns.lineTotal")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {po.lines.map((line) => {
              const open = Math.max(0, line.qtyOrdered.sub(line.qtyCancelled).sub(line.qtyReceived).toNumber());
              return (
                <TableRow key={line.id}>
                  <TableCell className="text-muted-foreground">{line.lineNo}</TableCell>
                  <TableCell>
                    <Link href={`/master-data/skus/${line.sku.id}`} className="font-mono font-medium text-primary hover:underline">
                      {line.sku.code}
                    </Link>
                    <span className="ml-2 text-muted-foreground">{line.sku.name}</span>
                  </TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(line.qtyOrdered.toString(), locale)}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(line.qtyReceived.toString(), locale)}</TableCell>
                  <TableCell className="tabular text-right">
                    {open > 0 ? formatQuantity(open, locale) : <Badge variant="secondary">{t("complete")}</Badge>}
                  </TableCell>
                  <TableCell className="tabular text-right">{formatUnitCost(line.unitCost)}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(line.qtyOrdered.mul(line.unitCost))}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={2} className="font-medium">{tc("total")}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(ordered, locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(received, locale)}</TableCell>
              <TableCell />
              <TableCell />
              <TableCell className="tabular text-right font-semibold">{formatUSD(total)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("sections.receipts")}</CardTitle>
        </CardHeader>
        <CardContent>
          {po.goodsReceipts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noReceipts")}</p>
          ) : (
            <ul className="divide-y">
              {po.goodsReceipts.map((grn) => (
                <li key={grn.id}>
                  <Link href={`/inbound/receiving/${grn.id}`} className="flex min-h-11 items-center gap-3 py-2 hover:bg-muted/50">
                    <span className="font-mono text-sm font-medium">{grn.grnNumber}</span>
                    <span className="text-xs text-muted-foreground">{formatDate(grn.receivedAt, locale)}</span>
                    <span className="ml-auto">
                      <StatusBadge status={grn.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
