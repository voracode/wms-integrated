import { Ban, CheckCheck } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { decodeReason } from "@/lib/inbound/putaway-engine";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { cancelReceiptAction, completeReceivingAction } from "../actions";

import { QcForm, type QcLine } from "./qc-form";
import { ReceivingWorkspace, type ExpectedRow, type WorkspaceLine } from "./receiving-workspace";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.receiving"))("grnTitle") };
}

export default async function GoodsReceiptPage({ params, searchParams }: Props) {
  const session = await requirePermission("inbound.view");
  const [{ id }, raw, t, tQc, tPut, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("inbound.receiving"),
    getTranslations("inbound.qc"),
    getTranslations("inbound.putaway"),
    getLocale(),
  ]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const grn = await db.goodsReceipt.findUnique({
    where: { id },
    include: {
      supplier: { select: { name: true } },
      warehouse: { select: { code: true, name: true } },
      purchaseOrder: { select: { id: true, poNumber: true } },
      stockTransfer: { select: { id: true, transferNumber: true } },
      receivingBin: { select: { code: true } },
      receivedBy: { select: { name: true } },
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          sku: { select: { code: true, name: true, trackingType: true } },
          batch: { select: { batchNo: true, isDefault: true, expiryDate: true } },
          serialNumbers: { orderBy: { serialNo: "asc" }, select: { id: true, serialNo: true } },
        },
      },
    },
  });
  if (!grn || !hasWarehouseAccess(session.user, grn.warehouseId)) notFound();

  const role = session.user.role;
  const canReceive = can(role, "inbound.receive");
  const canQc = can(role, "inbound.qc");
  const fmt = (value: number | string) => formatQuantity(value, locale);

  const lines = grn.lines.map((l) => ({
    id: l.id,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    tracking: l.sku.trackingType,
    batchNo: l.batch.isDefault ? null : l.batch.batchNo,
    expiry: l.batch.expiryDate ? formatDateOnlyDisplay(l.batch.expiryDate, locale) : null,
    qty: l.qtyReceived.toNumber(),
    serials: l.serialNumbers,
  })) satisfies WorkspaceLine[];

  // What the PO still expects, against what this receipt has counted so far.
  let expected: ExpectedRow[] = [];
  if (grn.status === "RECEIVING" && grn.purchaseOrderId) {
    const poLines = await db.purchaseOrderLine.findMany({
      where: { purchaseOrderId: grn.purchaseOrderId },
      orderBy: { lineNo: "asc" },
      include: { sku: { select: { code: true, name: true } } },
    });
    const bySku = new Map<string, ExpectedRow>();
    for (const line of poLines) {
      const open = Math.max(0, line.qtyOrdered.sub(line.qtyCancelled).sub(line.qtyReceived).toNumber());
      const row = bySku.get(line.skuId) ?? { skuCode: line.sku.code, skuName: line.sku.name, open: 0, counted: 0 };
      row.open += open;
      bySku.set(line.skuId, row);
    }
    for (const line of grn.lines) {
      const row = bySku.get(line.skuId);
      if (row) row.counted += line.qtyReceived.toNumber();
    }
    expected = [...bySku.values()];
  }

  const tasks =
    grn.status === "PUTAWAY_PENDING" || grn.status === "COMPLETED"
      ? await db.putawayTask.findMany({
          where: { goodsReceiptLine: { goodsReceiptId: id } },
          orderBy: [{ status: "asc" }, { createdAt: "asc" }],
          include: {
            sku: { select: { code: true, name: true } },
            suggestedBin: { select: { code: true } },
            actualBin: { select: { code: true } },
          },
        })
      : [];

  const showCounts = grn.status !== "RECEIVING";
  const qcLines = grn.lines.map((l) => ({
    id: l.id,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    tracking: l.sku.trackingType,
    batchNo: l.batch.isDefault ? null : l.batch.batchNo,
    received: l.qtyReceived.toNumber(),
  })) satisfies QcLine[];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{grn.grnNumber}</span>}
        description={`${grn.supplier.name} · ${grn.warehouse.code}`}
        back={{ href: "/inbound/receiving", label: t("title") }}
        actions={<StatusBadge status={grn.status} className="h-8 px-3 text-sm" />}
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">{grn.stockTransfer ? t("transfer") : t("po")}</dt>
          <dd className="mt-0.5 text-sm font-medium">
            {grn.stockTransfer ? (
              <Link href={`/inventory/transfers/${grn.stockTransfer.id}`} className="font-mono text-primary hover:underline">
                {grn.stockTransfer.transferNumber}
              </Link>
            ) : grn.purchaseOrder ? (
              <Link href={`/inbound/purchase-orders/${grn.purchaseOrder.id}`} className="font-mono text-primary hover:underline">
                {grn.purchaseOrder.poNumber}
              </Link>
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("dock")}</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium">{grn.receivingBin?.code ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("receivedBy")}</dt>
          <dd className="mt-0.5 text-sm font-medium">{grn.receivedBy?.name ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("started")}</dt>
          <dd className="mt-0.5 text-sm font-medium">{formatDate(grn.createdAt, locale)}</dd>
        </div>
      </dl>

      {grn.status === "RECEIVING" &&
        (canReceive ? (
          <>
            <ReceivingWorkspace grnId={grn.id} lines={lines} expected={expected} locale={locale} />
            <div className="flex flex-wrap items-center gap-3 border-t pt-5">
              <form action={completeReceivingAction}>
                <input type="hidden" name="grnId" value={grn.id} />
                <Button type="submit" size="lg" disabled={lines.length === 0}>
                  <CheckCheck aria-hidden />
                  {t("complete")}
                </Button>
              </form>
              <form action={cancelReceiptAction}>
                <input type="hidden" name="grnId" value={grn.id} />
                <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
                  <Ban aria-hidden />
                  {t("discard")}
                </Button>
              </form>
              <p className="basis-full text-xs text-muted-foreground sm:basis-auto">{t("completeHint")}</p>
            </div>
          </>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("countingInProgress")}</p>
        ))}

      {grn.status === "QC_PENDING" &&
        (canQc ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tQc("title")}</CardTitle>
              <p className="text-sm text-muted-foreground">{tQc("description")}</p>
            </CardHeader>
            <CardContent>
              <QcForm grnId={grn.id} lines={qcLines} locale={locale} />
            </CardContent>
          </Card>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{tQc("waiting")}</p>
        ))}

      {showCounts && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("counted")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("sku")}</TableHead>
                <TableHead className="text-right">{tQc("received")}</TableHead>
                <TableHead className="text-right">{tQc("passed")}</TableHead>
                <TableHead className="text-right">{tQc("damaged")}</TableHead>
                <TableHead className="text-right">{tQc("quarantined")}</TableHead>
                <TableHead>{tQc("verdict")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {grn.lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <span className="font-mono font-medium">{l.sku.code}</span>
                    <span className="ml-2 text-muted-foreground">{l.sku.name}</span>
                    {!l.batch.isDefault && <span className="ml-2 font-mono text-xs text-muted-foreground">{l.batch.batchNo}</span>}
                  </TableCell>
                  <TableCell className="tabular text-right">{fmt(l.qtyReceived.toString())}</TableCell>
                  <TableCell className="tabular text-right">{l.qcStatus === "PENDING" ? "—" : fmt(l.qtyPassed.toString())}</TableCell>
                  <TableCell className="tabular text-right">{l.qcStatus === "PENDING" ? "—" : fmt(l.qtyDamaged.toString())}</TableCell>
                  <TableCell className="tabular text-right">{l.qcStatus === "PENDING" ? "—" : fmt(l.qtyQuarantined.toString())}</TableCell>
                  <TableCell>
                    <StatusBadge status={l.qcStatus} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {tasks.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{tPut("title")}</CardTitle>
          </CardHeader>
          <ul className="divide-y">
            {tasks.map((task) => {
              const reason = decodeReason(task.suggestionReason);
              return (
                <li key={task.id}>
                  <Link href={`/inbound/putaway/${task.id}`} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-muted/50">
                    <span className="min-w-0 text-sm">
                      <span className="font-mono font-medium">{task.sku.code}</span>
                      <span className="ml-2 text-muted-foreground">× {fmt(task.qty.toString())}</span>
                    </span>
                    <StatusBadge status={task.stockStatus} />
                    <span className="text-xs text-muted-foreground">
                      {task.actualBin
                        ? `→ ${task.actualBin.code}`
                        : task.suggestedBin
                          ? `→ ${task.suggestedBin.code}${reason && tPut.has(`reasons.${reason.code}` as never) ? ` · ${(tPut as unknown as (k: string, v?: object) => string)(`reasons.${reason.code}`, { rule: reason.ruleName ?? "" })}` : ""}`
                          : tPut("reasons.no_location")}
                    </span>
                    <span className="ml-auto">
                      <StatusBadge status={task.status} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
