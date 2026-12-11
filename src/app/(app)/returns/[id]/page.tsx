import { Ban, Check, ClipboardCheck, PackageCheck, Scale, X } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { EnterAdvances } from "@/components/forms/enter-advances";
import { authorizeRmaAction, cancelRmaAction, closeRmaReceivingAction, rejectRmaAction } from "../actions";

import { DecideForm, type DecideLine } from "./decide-form";
import { InspectForm, type InspectLine, type SupplierOption } from "./inspect-form";
import { ReceiveForm, type ReceiveLine } from "./receive-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const LIST = "/returns";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("returns"))("detailTitle") };
}

export default async function ReturnPage({ params, searchParams }: Props) {
  const session = await requirePermission("rma.view");
  const [{ id }, raw, t, tReason, locale] = await Promise.all([params, searchParams, getTranslations("returns"), getTranslations("rmaReason"), getLocale()]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const rma = await db.rma.findUnique({
    where: { id },
    include: {
      warehouse: { select: { code: true, name: true } },
      salesOrder: { select: { id: true, orderNumber: true } },
      createdBy: { select: { name: true } },
      authorizedBy: { select: { name: true } },
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          sku: { select: { code: true, name: true, trackingType: true } },
          batch: { select: { batchNo: true, isDefault: true } },
          serialNumber: { select: { serialNo: true } },
          inspectedBy: { select: { name: true } },
          restockBin: { select: { code: true } },
          supplier: { select: { code: true, name: true } },
        },
      },
    },
  });
  if (!rma || !hasWarehouseAccess(session.user, rma.warehouseId)) notFound();

  const role = session.user.role;
  const canIntake = can(role, "rma.intake");
  const canInspect = can(role, "rma.inspect");
  const canDecide = can(role, "rma.decide");
  const status = rma.status;
  const fmt = (value: { toString(): string }) => formatQuantity(value.toString(), locale);
  const rmaLines = rma.lines;
  const sum = (pick: (line: (typeof rmaLines)[number]) => number) => rmaLines.reduce((s, l) => s + pick(l), 0);

  const anyReceived = rma.lines.some((l) => l.qtyReceived.gt(0));
  const nothingReceived = !anyReceived;
  const closed = status === "COMPLETED" || status === "REJECTED" || status === "CANCELLED";

  // What each panel needs, loaded only when that panel is going to be shown.
  const receiving = status === "AUTHORIZED" && canIntake;
  const inspecting = status === "RECEIVED" && canInspect;
  const deciding = status === "INSPECTED" && canDecide;
  const returnsBin = receiving
    ? await db.bin.findFirst({ where: { warehouseId: rma.warehouseId, status: "ACTIVE", zone: { type: "RETURNS", isActive: true } }, orderBy: { code: "asc" }, select: { code: true } })
    : null;
  const suppliers: SupplierOption[] = inspecting
    ? (await db.supplier.findMany({ where: { isActive: true, businessUnit: { warehouses: { some: { id: rma.warehouseId } } } }, orderBy: { name: "asc" }, take: 500, select: { id: true, code: true, name: true } })).map((s) => ({ id: s.id, label: `${s.code} — ${s.name}` }))
    : [];

  const receiveLines: ReceiveLine[] = rma.lines
    .filter((l) => l.qtyReceived.lt(l.qtyRequested))
    .map((l) => ({
      id: l.id,
      skuCode: l.sku.code,
      skuName: l.sku.name,
      serial: l.sku.trackingType === "SERIAL",
      batchNo: l.batch && !l.batch.isDefault ? l.batch.batchNo : null,
      remaining: l.qtyRequested.sub(l.qtyReceived).toNumber(),
    }));
  const inspectLines: InspectLine[] = rma.lines.map((l) => ({
    id: l.id,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    serialNo: l.serialNumber?.serialNo ?? null,
    received: l.qtyReceived.toNumber(),
    disposition: l.disposition === "PENDING" ? "" : l.disposition,
    notes: l.inspectionNotes ?? "",
    supplierId: l.supplierId ?? "",
  }));
  const decideLines: DecideLine[] = rma.lines.map((l) => ({
    id: l.id,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    serialNo: l.serialNumber?.serialNo ?? null,
    received: l.qtyReceived.toNumber(),
    disposition: l.disposition,
    notes: l.inspectionNotes,
    inspectorName: l.inspectedBy?.name ?? null,
    supplierName: l.supplier ? l.supplier.name : null,
  }));

  const action = (act: (formData: FormData) => Promise<void>, label: string, icon: React.ReactNode, variant: "default" | "outline" | "ghost" = "outline", danger = false) => (
    <form action={act}>
      <input type="hidden" name="id" value={rma.id} />
      <Button type="submit" variant={variant} className={danger ? "text-destructive hover:text-destructive" : undefined}>
        {icon}
        {label}
      </Button>
    </form>
  );

  const facts: [string, React.ReactNode][] = [
    [
      t("columns.order"),
      rma.salesOrder ? (
        <Link href={`/outbound/orders/${rma.salesOrder.id}`} className="font-mono text-primary hover:underline">
          {rma.salesOrder.orderNumber}
        </Link>
      ) : (
        "—"
      ),
    ],
    [t("facts.customer"), rma.customerName],
    [t("reason"), tReason(rma.reason)],
    [t("facts.externalRef"), rma.externalRef ?? "—"],
    [t("facts.requestedAt"), formatDateTime(rma.requestedAt, locale)],
    [t("facts.authorizedAt"), rma.authorizedAt ? `${formatDateTime(rma.authorizedAt, locale)}${rma.authorizedBy ? ` · ${rma.authorizedBy.name}` : ""}` : "—"],
    [t("facts.receivedAt"), rma.receivedAt ? formatDateTime(rma.receivedAt, locale) : "—"],
    [t("facts.completedAt"), rma.completedAt ? formatDateTime(rma.completedAt, locale) : "—"],
  ];
  const contact = [rma.customerEmail, rma.customerPhone].filter(Boolean).join(" · ");

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        className="mb-0"
        title={<span className="font-mono">{rma.rmaNumber}</span>}
        description={`${rma.warehouse.name} · ${tReason(rma.reason)}`}
        back={{ href: LIST, label: t("title") }}
        actions={
          <>
            <StatusBadge status={status} className="h-8 px-3 text-sm" />
            {status === "RMA_PENDING" && canDecide && action(authorizeRmaAction, t("authorize"), <Check aria-hidden />, "default")}
            {(status === "RMA_PENDING" || status === "AUTHORIZED") && nothingReceived && canIntake && action(cancelRmaAction, t("cancel"), <Ban aria-hidden />, "ghost", true)}
          </>
        }
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
        {contact && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{t("facts.contact")}</dt>
            <dd className="mt-0.5 text-sm">{contact}</dd>
          </div>
        )}
        {rma.resolutionNotes && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{status === "REJECTED" ? t("facts.rejectionReason") : t("facts.resolutionNotes")}</dt>
            <dd className={`mt-0.5 text-sm ${status === "REJECTED" ? "font-medium text-destructive" : ""}`}>{rma.resolutionNotes}</dd>
          </div>
        )}
      </dl>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.sku")}</TableHead>
              <TableHead className="text-right">{t("columns.requested")}</TableHead>
              <TableHead className="text-right">{t("columns.received")}</TableHead>
              <TableHead className="text-right">{t("columns.restocked")}</TableHead>
              <TableHead className="text-right">{t("columns.toSupplier")}</TableHead>
              <TableHead className="text-right">{t("columns.writtenOff")}</TableHead>
              <TableHead>{t("columns.disposition")}</TableHead>
              <TableHead>{t("columns.inspection")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rma.lines.map((line) => {
              const done = status === "COMPLETED";
              return (
                <TableRow key={line.id}>
                  <TableCell>
                    <span className="font-mono font-medium">{line.sku.code}</span>
                    <span className="ml-2 text-muted-foreground">{line.sku.name}</span>
                    {line.serialNumber && (
                      <p className="text-xs text-muted-foreground">
                        {t("columns.serial")}: <span className="font-mono">{line.serialNumber.serialNo}</span>
                      </p>
                    )}
                    {line.batch && !line.batch.isDefault && (
                      <p className="text-xs text-muted-foreground">
                        {t("columns.batch")}: <span className="font-mono">{line.batch.batchNo}</span>
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="tabular text-right">{fmt(line.qtyRequested)}</TableCell>
                  <TableCell className="tabular text-right">{line.qtyReceived.isZero() ? "—" : fmt(line.qtyReceived)}</TableCell>
                  <TableCell className="tabular text-right">
                    {done && !line.qtyRestocked.isZero() ? fmt(line.qtyRestocked) : "—"}
                    {done && line.restockBin && !line.qtyRestocked.isZero() && <p className="font-mono text-[11px] text-muted-foreground">{line.restockBin.code}</p>}
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {done && !line.qtyReturnedToSupplier.isZero() ? fmt(line.qtyReturnedToSupplier) : "—"}
                    {line.supplier && (done ? !line.qtyReturnedToSupplier.isZero() : line.disposition === "RETURN_TO_SUPPLIER") && <p className="text-[11px] text-muted-foreground">{line.supplier.name}</p>}
                  </TableCell>
                  <TableCell className="tabular text-right">{done && !line.qtyWrittenOff.isZero() ? fmt(line.qtyWrittenOff) : "—"}</TableCell>
                  <TableCell>{line.disposition === "PENDING" ? <span className="text-muted-foreground">—</span> : <StatusBadge status={line.disposition} />}</TableCell>
                  <TableCell className="max-w-64 text-sm">
                    {line.inspectionNotes ? <p className="whitespace-pre-wrap">{line.inspectionNotes}</p> : <span className="text-muted-foreground">—</span>}
                    {line.inspectedBy && line.inspectedAt && (
                      <p className="text-[11px] text-muted-foreground">
                        {line.inspectedBy.name} · {formatDateTime(line.inspectedAt, locale)}
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium">{t("total")}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(sum((l) => l.qtyRequested.toNumber()), locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{anyReceived ? formatQuantity(sum((l) => l.qtyReceived.toNumber()), locale) : "—"}</TableCell>
              <TableCell className="tabular text-right font-medium">{status === "COMPLETED" ? formatQuantity(sum((l) => l.qtyRestocked.toNumber()), locale) : "—"}</TableCell>
              <TableCell className="tabular text-right font-medium">{status === "COMPLETED" ? formatQuantity(sum((l) => l.qtyReturnedToSupplier.toNumber()), locale) : "—"}</TableCell>
              <TableCell className="tabular text-right font-medium">{status === "COMPLETED" ? formatQuantity(sum((l) => l.qtyWrittenOff.toNumber()), locale) : "—"}</TableCell>
              <TableCell colSpan={2} />
            </TableRow>
          </TableFooter>
        </Table>
      </Card>

      {status === "RMA_PENDING" &&
        (canDecide ? (
          <form action={rejectRmaAction} className="space-y-3 rounded-xl border bg-card p-4">
            <input type="hidden" name="id" value={rma.id} />
            <p className="text-sm text-muted-foreground">{t("pending.hint")}</p>
            <div className="flex flex-wrap items-end gap-3">
              <EnterAdvances className="min-w-64 flex-1 space-y-1.5 sm:max-w-md">
                <label htmlFor="reject-reason" className="text-sm leading-none font-medium">
                  {t("rejectReason")}
                </label>
                <Input id="reject-reason" name="reason" maxLength={500} required autoComplete="off" />
              </EnterAdvances>
              <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
                <X aria-hidden />
                {t("reject")}
              </Button>
            </div>
          </form>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("pending.waiting")}</p>
        ))}

      {status === "AUTHORIZED" &&
        (receiving ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <PackageCheck className="size-4 text-brand-teal" aria-hidden />
                  {t("receive.title")}
                </CardTitle>
                <p className="text-sm text-muted-foreground">{t("receive.hint")}</p>
                <p className={`text-sm ${returnsBin ? "text-muted-foreground" : "font-medium text-destructive"}`} role={returnsBin ? undefined : "alert"}>
                  {returnsBin ? t("receive.binNote", { bin: returnsBin.code }) : t("receive.noBin")}
                </p>
              </CardHeader>
              <CardContent>
                <ReceiveForm rmaId={rma.id} lines={receiveLines} locale={locale} />
              </CardContent>
            </Card>

            {anyReceived && canDecide && (
              <form action={closeRmaReceivingAction} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
                <input type="hidden" name="id" value={rma.id} />
                <Button type="submit" variant="outline">
                  <Check aria-hidden />
                  {t("receive.close")}
                </Button>
                <p className="min-w-64 flex-1 text-xs text-muted-foreground">{t("receive.closeHint")}</p>
              </form>
            )}
          </>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("receive.waiting")}</p>
        ))}

      {status === "AUTHORIZED" && nothingReceived && canDecide && (
        <form action={rejectRmaAction} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <input type="hidden" name="id" value={rma.id} />
          <EnterAdvances className="min-w-64 flex-1 space-y-1.5 sm:max-w-md">
            <label htmlFor="reject-reason-authorized" className="text-sm leading-none font-medium">
              {t("rejectReason")}
            </label>
            <Input id="reject-reason-authorized" name="reason" maxLength={500} required autoComplete="off" />
          </EnterAdvances>
          <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
            <X aria-hidden />
            {t("reject")}
          </Button>
        </form>
      )}

      {status === "RECEIVED" &&
        (inspecting ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ClipboardCheck className="size-4 text-brand-teal" aria-hidden />
                {t("inspect.title")}
              </CardTitle>
              <p className="text-sm text-muted-foreground">{t("inspect.hint")}</p>
            </CardHeader>
            <CardContent>
              <InspectForm rmaId={rma.id} lines={inspectLines} suppliers={suppliers} locale={locale} />
            </CardContent>
          </Card>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("inspect.waiting")}</p>
        ))}

      {status === "INSPECTED" &&
        (deciding ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Scale className="size-4 text-brand-teal" aria-hidden />
                {t("decide.title")}
              </CardTitle>
              <p className="text-sm text-muted-foreground">{t("decide.hint")}</p>
            </CardHeader>
            <CardContent>
              <DecideForm rmaId={rma.id} lines={decideLines} locale={locale} />
            </CardContent>
          </Card>
        ) : (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("decide.waiting")}</p>
        ))}

      {closed && (
        <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
          {status === "COMPLETED"
            ? t("closed.completed", {
                restocked: formatQuantity(sum((l) => l.qtyRestocked.toNumber()), locale),
                toSupplier: formatQuantity(sum((l) => l.qtyReturnedToSupplier.toNumber()), locale),
                writtenOff: formatQuantity(sum((l) => l.qtyWrittenOff.toNumber()), locale),
              })
            : status === "REJECTED"
              ? t("closed.rejected")
              : t("closed.cancelled")}
        </p>
      )}
    </div>
  );
}
