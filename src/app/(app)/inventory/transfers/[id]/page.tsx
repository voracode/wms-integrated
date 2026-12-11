import {
  ArrowRight,
  Ban,
  Building2,
  Check,
  ClipboardCheck,
  FileWarning,
  Inbox,
  PackageCheck,
  PackageX,
  Printer,
  Send,
  Truck,
  Undo2,
} from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionForm, Field, FieldTextarea } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatUnitCost, formatUSD } from "@/lib/currency";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { loadPutawayContext } from "@/lib/inbound/putaway";
import { planPutaway } from "@/lib/inbound/putaway-engine";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { suggestRequestMapping } from "@/lib/inventory/transfers";
import { isUuid } from "@/lib/validation";

import {
  approveTransferAction,
  approveTransferRequestAction,
  cancelTransferAction,
  closeTransferShortAction,
  decideClaimAction,
  receiveTransferAction,
  receiveTransferIntoGrnAction,
  requestTransferAction,
  shipTransferAction,
} from "../actions";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations("inventory.transfers"))("detailTitle"),
  };
}

export default async function TransferPage({ params, searchParams }: Props) {
  const session = await requirePermission("inventory.transfer.manage");
  const [{ id }, raw, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("inventory.transfers"),
    getLocale(),
  ]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const transfer = await db.stockTransfer.findUnique({
    where: { id },
    include: {
      fromWarehouse: { select: { code: true, name: true } },
      toWarehouse: { select: { code: true, name: true } },
      fromBusinessUnit: { select: { code: true, name: true } },
      toBusinessUnit: { select: { code: true, name: true } },
      createdBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
      goodsReceipt: { select: { id: true, grnNumber: true, status: true } },
      returnOf: { select: { id: true, transferNumber: true } },
      returns: { orderBy: { createdAt: "asc" }, select: { id: true, transferNumber: true, status: true } },
      claims: {
        orderBy: { raisedAt: "asc" },
        include: {
          raisedBy: { select: { name: true } },
          decidedBy: { select: { name: true } },
          lines: { include: { transferLine: { select: { sku: { select: { code: true } } } } } },
        },
      },
      requestLines: {
        orderBy: { lineNo: "asc" },
        include: { sku: { select: { code: true, name: true } } },
      },
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          sku: { select: { code: true, name: true } },
          batch: { select: { batchNo: true, isDefault: true } },
          fromBin: { select: { code: true } },
          toBin: { select: { code: true } },
        },
      },
    },
  });
  // Visible to people who can see either end of the move.
  if (
    !transfer ||
    !(
      hasWarehouseAccess(session.user, transfer.fromWarehouseId) ||
      hasWarehouseAccess(session.user, transfer.toWarehouseId)
    )
  )
    notFound();

  const role = session.user.role;
  const atSource = hasWarehouseAccess(session.user, transfer.fromWarehouseId);
  const atDestination = hasWarehouseAccess(
    session.user,
    transfer.toWarehouseId,
  );
  const canApprove = can(role, "inventory.count.approve");
  const status = transfer.status;
  const fmt = (v: { toString(): string }) =>
    formatQuantity(v.toString(), locale);

  const requested = transfer.lines.reduce(
    (s, l) => s + l.qtyRequested.toNumber(),
    0,
  );
  const shipped = transfer.lines.reduce(
    (s, l) => s + l.qtyShipped.toNumber(),
    0,
  );
  const received = transfer.lines.reduce(
    (s, l) => s + l.qtyReceived.toNumber(),
    0,
  );
  const interUnit = transfer.kind === "INTER_UNIT";
  const value = transfer.lines.reduce(
    (s, l) => s + (l.lineValue?.toNumber() ?? 0),
    0,
  );
  const priced = interUnit && transfer.lines.some((l) => l.lineValue);
  // A request from the receiving unit waits for the sender to map its SKUs; then it is an ordinary transfer.
  const awaitingMapping =
    transfer.requestedByReceiver &&
    status === "REQUESTED" &&
    transfer.lines.length === 0;
  const mapping =
    awaitingMapping && atSource && canApprove
      ? await suggestRequestMapping(transfer.id)
      : new Map<string, { code: string; name: string; linked: boolean }>();
  const canCancel =
    (status === "DRAFT" || status === "REQUESTED" || status === "APPROVED") &&
    (atSource ||
      (transfer.requestedByReceiver &&
        status === "REQUESTED" &&
        atDestination));
  // Inter-unit goods may arrive like a purchase: a GRN with QC and putaway.
  const viaGrn =
    interUnit &&
    !transfer.returnOfId &&
    status === "IN_TRANSIT" &&
    received === 0 &&
    atDestination &&
    can(role, "inbound.receive") &&
    !transfer.goodsReceipt;

  // Where each arriving line would best go: the same engine that suggests putaway bins.
  const receiving =
    (status === "IN_TRANSIT" || status === "PARTIALLY_RECEIVED") &&
    atDestination;
  // What has not come is declared missing by the receiver; between units the sender then decides the claim.
  const canCloseShort = receiving && !transfer.goodsReceipt;
  const missing = transfer.lines.reduce(
    (s, l) => s + l.qtyMissing.toNumber(),
    0,
  );
  // The receiving unit may send goods of an inter-unit purchase back to the seller.
  const canReturn =
    interUnit &&
    !transfer.returnOfId &&
    atDestination &&
    (status === "RECEIVED" || status === "PARTIALLY_RECEIVED") &&
    received > 0;
  const suggestions = new Map<string, string>();
  if (receiving) {
    const pending = transfer.lines.filter((l) =>
      l.qtyShipped.gt(l.qtyReceived),
    );
    // Inter-unit lines arrive as the receiving unit's SKU.
    const target = (l: (typeof pending)[number]) => l.toSkuId ?? l.skuId;
    const context = await loadPutawayContext(
      db,
      transfer.toWarehouseId,
      pending.map(target),
    );
    const binCodes = new Map(context.bins.map((b) => [b.id, b.code]));
    for (const line of pending) {
      const [first] = planPutaway(
        context,
        target(line),
        line.qtyShipped.sub(line.qtyReceived).toNumber(),
        "AVAILABLE",
      );
      const code = first?.recommendation.binId
        ? binCodes.get(first.recommendation.binId)
        : undefined;
      if (code) suggestions.set(line.id, code);
    }
  }

  const form = (
    action: (formData: FormData) => Promise<void>,
    label: string,
    icon: React.ReactNode,
    variant: "default" | "outline" | "ghost" = "outline",
    danger = false,
  ) => (
    <form action={action}>
      <input type="hidden" name="id" value={transfer.id} />
      <Button
        type="submit"
        variant={variant}
        className={
          danger ? "text-destructive hover:text-destructive" : undefined
        }
      >
        {icon}
        {label}
      </Button>
    </form>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{transfer.transferNumber}</span>}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            {interUnit
              ? `${transfer.fromBusinessUnit.name} · ${transfer.fromWarehouse.name}`
              : transfer.fromWarehouse.name}
            <ArrowRight className="size-4" aria-hidden />
            {interUnit
              ? `${transfer.toBusinessUnit.name} · ${transfer.toWarehouse.name}`
              : transfer.toWarehouse.name}
            {interUnit && (
              <Badge variant="outline" className="gap-1">
                <Building2 className="size-3" aria-hidden />
                {t("kinds.INTER_UNIT")}
              </Badge>
            )}
          </span>
        }
        back={{ href: "/inventory/transfers", label: t("title") }}
        actions={
          <>
            <StatusBadge status={status} className="h-8 px-3 text-sm" />
            {status !== "DRAFT" && status !== "CANCELLED" && (
              <Button asChild variant="outline">
                <Link
                  href={`/inventory/transfers/${transfer.id}/print`}
                  target="_blank"
                >
                  <Printer aria-hidden />
                  {t("print")}
                </Link>
              </Button>
            )}
            {status === "DRAFT" &&
              atSource &&
              form(
                requestTransferAction,
                t("request"),
                <Send aria-hidden />,
                "default",
              )}
            {status === "REQUESTED" &&
              !awaitingMapping &&
              atSource &&
              canApprove &&
              form(
                approveTransferAction,
                t("approve"),
                <Check aria-hidden />,
                "default",
              )}
            {status === "APPROVED" &&
              atSource &&
              form(
                shipTransferAction,
                t("ship"),
                <Truck aria-hidden />,
                "default",
              )}
            {canReturn && (
              <Button asChild variant="outline">
                <Link href={`/inventory/transfers/${transfer.id}/return`}>
                  <Undo2 aria-hidden />
                  {t("returnGoods")}
                </Link>
              </Button>
            )}
            {canCancel &&
              form(
                cancelTransferAction,
                t("cancel"),
                <Ban aria-hidden />,
                "ghost",
                true,
              )}
          </>
        }
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          [t("createdBy"), transfer.createdBy?.name ?? "—"],
          [t("approvedBy"), transfer.approvedBy?.name ?? "—"],
          [
            t("shippedAt"),
            transfer.shippedAt
              ? formatDateTime(transfer.shippedAt, locale)
              : "—",
          ],
          [
            t("receivedAt"),
            transfer.receivedAt
              ? formatDateTime(transfer.receivedAt, locale)
              : "—",
          ],
          ...(interUnit
            ? [
                ...(transfer.returnOfId ? [] : [[t("markup"), `${transfer.markupPercent.toString()}%`]]),
                [
                  t("transferValue"),
                  priced ? formatUSD(value) : t("pricedWhenShipped"),
                ],
              ]
            : []),
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
        {transfer.notes && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{t("notes")}</dt>
            <dd className="mt-0.5 text-sm">{transfer.notes}</dd>
          </div>
        )}
      </dl>

      {transfer.returnOf && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm">
          <Undo2 className="size-4 text-brand-teal" aria-hidden />
          {t("returnOf")}
          <Link
            href={`/inventory/transfers/${transfer.returnOf.id}`}
            className="font-mono text-primary hover:underline"
          >
            {transfer.returnOf.transferNumber}
          </Link>
          <span className="text-muted-foreground">{t("returnOfHint")}</span>
        </p>
      )}

      {transfer.returns.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm">
          <Undo2 className="size-4 text-brand-teal" aria-hidden />
          {t("returnsList")}
          {transfer.returns.map((r) => (
            <span key={r.id} className="inline-flex items-center gap-1.5">
              <Link
                href={`/inventory/transfers/${r.id}`}
                className="font-mono text-primary hover:underline"
              >
                {r.transferNumber}
              </Link>
              <StatusBadge status={r.status} />
            </span>
          ))}
        </p>
      )}

      {transfer.goodsReceipt && (
        <p className="flex items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm">
          <ClipboardCheck className="size-4 text-brand-teal" aria-hidden />
          {t("grnLink")}
          <Link
            href={`/inbound/receiving/${transfer.goodsReceipt.id}`}
            className="font-mono text-primary hover:underline"
          >
            {transfer.goodsReceipt.grnNumber}
          </Link>
          <StatusBadge status={transfer.goodsReceipt.status} />
        </p>
      )}

      {transfer.requestLines.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Inbox className="size-4 text-brand-teal" aria-hidden />
              {t("requestTitle", { unit: transfer.toBusinessUnit.code })}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {awaitingMapping
                ? t("requestHintOpen", { unit: transfer.fromBusinessUnit.code })
                : t("requestHintDone")}
            </p>
          </CardHeader>
          <CardContent>
            {awaitingMapping && atSource && canApprove ? (
              <ActionForm
                action={approveTransferRequestAction}
                hidden={{ id: transfer.id }}
                submitLabel={t("mapAndApprove")}
              >
                <ul className="space-y-3">
                  {transfer.requestLines.map((line) => {
                    const suggestion = mapping.get(line.id);
                    return (
                      <li
                        key={line.id}
                        className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_6rem_12rem] sm:items-end"
                      >
                        <div className="min-w-0 text-sm">
                          <p className="text-xs text-muted-foreground">
                            {t("theirSku", {
                              unit: transfer.toBusinessUnit.code,
                            })}
                          </p>
                          <p className="truncate">
                            <span className="font-mono font-medium">
                              {line.sku.code}
                            </span>{" "}
                            <span className="text-muted-foreground">
                              {line.sku.name}
                            </span>
                          </p>
                        </div>
                        <p className="tabular text-sm sm:text-right">
                          {fmt(line.qty)}
                        </p>
                        <Field
                          name={`map_${line.id}`}
                          label={t("yourSku", {
                            unit: transfer.fromBusinessUnit.code,
                          })}
                          defaultValue={suggestion?.code ?? ""}
                          autoComplete="off"
                          className="font-mono"
                          hint={
                            suggestion
                              ? suggestion.linked
                                ? t("mappedByLink")
                                : t("mappedByCode")
                              : t("mapHint")
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              </ActionForm>
            ) : (
              <ul className="divide-y text-sm">
                {transfer.requestLines.map((line) => (
                  <li
                    key={line.id}
                    className="flex items-center justify-between gap-3 py-2"
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-mono font-medium">
                        {line.sku.code}
                      </span>{" "}
                      <span className="text-muted-foreground">
                        {line.sku.name}
                      </span>
                    </span>
                    <span className="tabular">{fmt(line.qty)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {transfer.lines.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead>{t("columns.batch")}</TableHead>
                <TableHead>{t("columns.fromBin")}</TableHead>
                <TableHead className="text-right">
                  {t("columns.requested")}
                </TableHead>
                <TableHead className="text-right">
                  {t("columns.shipped")}
                </TableHead>
                <TableHead className="text-right">
                  {t("columns.received")}
                </TableHead>
                <TableHead>{t("columns.toBin")}</TableHead>
                {priced && (
                  <TableHead className="text-right">
                    {t("columns.unitPrice")}
                  </TableHead>
                )}
                {priced && (
                  <TableHead className="text-right">
                    {t("columns.value")}
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {transfer.lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell>
                    <span className="font-mono font-medium">
                      {line.sku.code}
                    </span>
                    <span className="ml-2 text-muted-foreground">
                      {line.sku.name}
                    </span>
                    {line.stockStatus !== "AVAILABLE" && (
                      <StatusBadge
                        status={line.stockStatus}
                        className="ml-2"
                      />
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {line.batch.isDefault ? "—" : line.batch.batchNo}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {line.fromBin?.code ?? "—"}
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {fmt(line.qtyRequested)}
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {line.qtyShipped.isZero() ? "—" : fmt(line.qtyShipped)}
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {line.qtyReceived.isZero() ? "—" : fmt(line.qtyReceived)}
                    {line.qtyMissing.gt(0) && (
                      <span className="block text-xs text-destructive">
                        {t("missingQty", { qty: fmt(line.qtyMissing) })}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {line.toBin?.code ?? "—"}
                  </TableCell>
                  {priced && (
                    <TableCell className="tabular text-right">
                      {line.unitPrice ? formatUnitCost(line.unitPrice) : "—"}
                    </TableCell>
                  )}
                  {priced && (
                    <TableCell className="tabular text-right">
                      {line.lineValue ? formatUSD(line.lineValue) : "—"}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={3} className="font-medium">
                  {t("total")}
                </TableCell>
                <TableCell className="tabular text-right font-medium">
                  {formatQuantity(requested, locale)}
                </TableCell>
                <TableCell className="tabular text-right font-medium">
                  {shipped > 0 ? formatQuantity(shipped, locale) : "—"}
                </TableCell>
                <TableCell className="tabular text-right font-medium">
                  {received > 0 ? formatQuantity(received, locale) : "—"}
                  {missing > 0 && (
                    <span className="block text-xs text-destructive">
                      {t("missingQty", { qty: formatQuantity(missing, locale) })}
                    </span>
                  )}
                </TableCell>
                <TableCell />
                {priced && <TableCell />}
                {priced && (
                  <TableCell className="tabular text-right font-medium">
                    {formatUSD(value)}
                  </TableCell>
                )}
              </TableRow>
            </TableFooter>
          </Table>
        </Card>
      )}

      {viaGrn && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardCheck className="size-4 text-brand-teal" aria-hidden />
              {t("viaGrnTitle")}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {t("viaGrnHint", { unit: transfer.fromBusinessUnit.code })}
            </p>
          </CardHeader>
          <CardContent>
            <form action={receiveTransferIntoGrnAction}>
              <input type="hidden" name="id" value={transfer.id} />
              <Button type="submit">
                <ClipboardCheck aria-hidden />
                {t("viaGrn")}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {receiving && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PackageCheck className="size-4 text-brand-teal" aria-hidden />
              {t("receiveTitle")}
            </CardTitle>
            <p className="text-sm text-muted-foreground">{t("receiveHint")}</p>
          </CardHeader>
          <CardContent>
            <ActionForm
              action={receiveTransferAction}
              hidden={{ id: transfer.id }}
              submitLabel={t("receive")}
            >
              <ul className="space-y-4">
                {transfer.lines
                  .filter((l) => l.qtyShipped.gt(l.qtyReceived))
                  .map((line) => {
                    const remaining = line.qtyShipped.sub(line.qtyReceived);
                    return (
                      <li
                        key={line.id}
                        className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_8rem_11rem] sm:items-end"
                      >
                        <div className="min-w-0 text-sm">
                          <p className="truncate">
                            <span className="font-mono font-medium">
                              {line.sku.code}
                            </span>{" "}
                            <span className="text-muted-foreground">
                              {line.sku.name}
                            </span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("remaining", { qty: fmt(remaining) })}
                          </p>
                        </div>
                        <Field
                          name={`qty_${line.id}`}
                          label={t("receiveQty")}
                          inputMode="decimal"
                          defaultValue={remaining.toString()}
                          className="text-right"
                        />
                        <Field
                          name={`bin_${line.id}`}
                          label={t("receiveBin")}
                          defaultValue={suggestions.get(line.id) ?? ""}
                          autoComplete="off"
                          className="font-mono"
                          hint={
                            suggestions.has(line.id)
                              ? t("suggested")
                              : undefined
                          }
                        />
                      </li>
                    );
                  })}
              </ul>
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {canCloseShort && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PackageX className="size-4 text-destructive" aria-hidden />
              {t("closeShortTitle")}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {interUnit
                ? t("closeShortHintUnits", { unit: transfer.fromBusinessUnit.code })
                : t("closeShortHint")}
            </p>
          </CardHeader>
          <CardContent>
            <ActionForm
              action={closeTransferShortAction}
              hidden={{ id: transfer.id }}
              submitLabel={t("closeShort")}
            >
              <FieldTextarea name="notes" label={t("closeShortNotes")} rows={2} />
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {transfer.claims.map((claim) => {
        // Who raised a claim does not decide it (except a super admin).
        const ownClaim = claim.raisedById === session.user.id && role !== "SUPER_ADMIN";
        const decide = claim.status === "OPEN" && atSource && canApprove && !ownClaim;
        return (
          <Card key={claim.id}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <FileWarning className="size-4 text-brand-teal" aria-hidden />
                {t("claimTitle", { number: claim.claimNumber })}
                <StatusBadge status={claim.status} />
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                {claim.status === "OPEN"
                  ? t("claimOpenHint", { unit: transfer.fromBusinessUnit.code })
                  : !interUnit
                    ? t("claimWrittenOff")
                    : claim.status === "ACCEPTED"
                      ? t("claimAcceptedHint", { unit: transfer.fromBusinessUnit.code })
                      : t("claimRejectedHint", { unit: transfer.toBusinessUnit.code })}
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">{t("claimValue")}</dt>
                  <dd className="tabular mt-0.5 font-medium">{formatUSD(claim.value)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("claimRaised")}</dt>
                  <dd className="mt-0.5">
                    {formatDateTime(claim.raisedAt, locale)} · {claim.raisedBy?.name ?? "—"}
                  </dd>
                </div>
                {claim.decidedAt && (
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("claimDecided")}</dt>
                    <dd className="mt-0.5">
                      {formatDateTime(claim.decidedAt, locale)} · {claim.decidedBy?.name ?? "—"}
                    </dd>
                  </div>
                )}
                <div className="sm:col-span-3">
                  <dt className="text-xs text-muted-foreground">{t("claimLines")}</dt>
                  <dd className="mt-0.5">
                    {claim.lines
                      .map((l) => `${l.transferLine.sku.code} × ${fmt(l.qty)}`)
                      .join(", ")}
                  </dd>
                </div>
                {claim.notes && (
                  <div className="sm:col-span-3">
                    <dt className="text-xs text-muted-foreground">{t("notes")}</dt>
                    <dd className="mt-0.5">{claim.notes}</dd>
                  </div>
                )}
                {claim.decisionNotes && (
                  <div className="sm:col-span-3">
                    <dt className="text-xs text-muted-foreground">{t("claimDecisionNotes")}</dt>
                    <dd className="mt-0.5">{claim.decisionNotes}</dd>
                  </div>
                )}
              </dl>
              {claim.status === "OPEN" && ownClaim && atSource && canApprove && (
                <p className="text-sm text-muted-foreground">{t("claimOwnHint")}</p>
              )}
              {decide && (
                <form action={decideClaimAction} className="space-y-3">
                  <input type="hidden" name="id" value={transfer.id} />
                  <input type="hidden" name="claimId" value={claim.id} />
                  <label className="block space-y-1.5 text-sm">
                    <span className="font-medium">{t("claimDecisionNotes")}</span>
                    <textarea
                      name="notes"
                      rows={2}
                      maxLength={1000}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" name="decision" value="accept">
                      <Check aria-hidden />
                      {t("claimAccept")}
                    </Button>
                    <Button type="submit" name="decision" value="reject" variant="outline">
                      <Ban aria-hidden />
                      {t("claimReject")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("claimDecisionHint", {
                      sender: transfer.fromBusinessUnit.code,
                      receiver: transfer.toBusinessUnit.code,
                    })}
                  </p>
                </form>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
