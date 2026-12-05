import { Ban, Check, RotateCcw, Send, X } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate, formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { MAX_COUNT_LINES, systemQuantitiesAt } from "@/lib/inventory/counts";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { approveCountAction, cancelCountAction, rejectCountAction, requestRecountAction, submitCountAction } from "../actions";
import { CountEntry, type EntryLine } from "../count-entry";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const DISPLAY_LIMIT = MAX_COUNT_LINES;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.counts"))("detailTitle") };
}

export default async function CountPage({ params, searchParams }: Props) {
  const session = await requirePermission("inventory.count.perform");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("inventory.counts"), getLocale()]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const count = await db.stockCount.findUnique({
    where: { id },
    include: {
      warehouse: { select: { code: true, name: true } },
      zone: { select: { code: true } },
      createdBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
      lines: {
        orderBy: [{ bin: { code: "asc" } }, { sku: { code: "asc" } }],
        take: DISPLAY_LIMIT,
        include: { sku: { select: { code: true, name: true } }, bin: { select: { code: true } }, batch: { select: { batchNo: true, isDefault: true } } },
      },
    },
  });
  if (!count || !hasWarehouseAccess(session.user, count.warehouseId)) notFound();

  const role = session.user.role;
  const canApprove = can(role, "inventory.count.approve");
  const canManage = can(role, "inventory.count.manage");
  const status = count.status;
  // Blind counters must not be able to read the book quantity, so it is simply never sent to them.
  const mayReadSystem = canApprove || !count.isBlind;
  const totalLines = await db.stockCountLine.count({ where: { stockCountId: id } });
  const entryLines: EntryLine[] = count.lines.map((l) => ({
    id: l.id,
    binCode: l.bin.code,
    skuCode: l.sku.code,
    skuName: l.sku.name,
    batchNo: l.batch.isDefault ? null : l.batch.batchNo,
    counted: l.countedQty ? l.countedQty.toString() : null,
    recount: l.status === "RECOUNT_REQUIRED",
    system: mayReadSystem ? l.snapshotQty.toString() : null,
  }));

  // What the books held when each line was counted (read back from the ledger), and what a unit is worth.
  const reviewing = (status === "PENDING_APPROVAL" || status === "APPROVED" || status === "REJECTED") && canApprove;
  const systemAtCount = new Map<string, string>();
  const avgCost = new Map<string, number>();
  if (reviewing) {
    // One query for every line, computed exactly as approval will compute it, so the review shows what approval posts.
    const settled = status === "APPROVED";
    const live = await systemQuantitiesAt(
      db,
      count.lines.filter((l) => !(settled && l.systemQtyAtApproval) && l.countedAt).map((l) => ({ id: l.id, binId: l.binId, skuId: l.skuId, batchId: l.batchId, at: l.countedAt as Date })),
      count.id,
    );
    for (const line of count.lines) {
      if (settled && line.systemQtyAtApproval) systemAtCount.set(line.id, line.systemQtyAtApproval.toString());
      else systemAtCount.set(line.id, (live.get(line.id) ?? line.snapshotQty).toString());
    }
    const valuations = await db.inventoryValuation.findMany({ where: { warehouseId: count.warehouseId, skuId: { in: [...new Set(count.lines.map((l) => l.skuId))] } } });
    for (const v of valuations) avgCost.set(v.skuId, v.avgUnitCost.toNumber());
  }
  const review = count.lines.map((l) => {
    const system = Number(systemAtCount.get(l.id) ?? l.snapshotQty.toString());
    const counted = l.countedQty?.toNumber() ?? system;
    const variance = status === "APPROVED" && l.varianceQty ? l.varianceQty.toNumber() : counted - system;
    const value = status === "APPROVED" && l.varianceValue ? l.varianceValue.toNumber() : variance * (avgCost.get(l.skuId) ?? 0);
    return { line: l, system, counted, variance, value };
  });
  const netValue = review.reduce((s, r) => s + r.value, 0);
  const differing = review.filter((r) => Math.abs(r.variance) > 0.0005);

  const action = (act: (formData: FormData) => Promise<void>, label: string, icon: React.ReactNode, variant: "default" | "outline" | "ghost" = "outline", danger = false) => (
    <form action={act}>
      <input type="hidden" name="id" value={count.id} />
      <Button type="submit" variant={variant} className={danger ? "text-destructive hover:text-destructive" : undefined}>
        {icon}
        {label}
      </Button>
    </form>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{count.countNumber}</span>}
        description={
          <span>
            {count.warehouse.name} · {t(`types.${count.type}`)} · {count.zone?.code ?? t("wholeWarehouse")}
            {count.isBlind && ` · ${t("blind")}`}
          </span>
        }
        back={{ href: "/inventory/cycle-counts", label: t("title") }}
        actions={
          <>
            <StatusBadge status={status} className="h-8 px-3 text-sm" />
            {status === "IN_PROGRESS" && can(role, "inventory.count.perform") && action(submitCountAction, t("submit"), <Send aria-hidden />, "default")}
            {(status === "IN_PROGRESS" || status === "DRAFT") && canManage && action(cancelCountAction, t("cancel"), <Ban aria-hidden />, "ghost", true)}
          </>
        }
      />
      <Notice searchParams={raw} />

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          [t("createdBy"), count.createdBy?.name ?? "—"],
          [t("snapshotAt"), count.snapshotAt ? formatDateTime(count.snapshotAt, locale) : "—"],
          [t("scheduledFor"), count.scheduledFor ? formatDate(count.scheduledFor, locale) : "—"],
          [t("approvedBy"), count.approvedBy?.name ?? "—"],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
        {count.notes && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{t("notes")}</dt>
            <dd className="mt-0.5 text-sm">{count.notes}</dd>
          </div>
        )}
        {status === "REJECTED" && count.rejectionReason && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{t("rejectionReason")}</dt>
            <dd className="mt-0.5 text-sm font-medium text-destructive">{count.rejectionReason}</dd>
          </div>
        )}
      </dl>

      {totalLines > DISPLAY_LIMIT && <p className="rounded-lg border border-warning/35 bg-warning/10 px-4 py-2 text-sm text-warning">{t("truncated", { shown: DISPLAY_LIMIT, total: totalLines })}</p>}

      {status === "IN_PROGRESS" && can(role, "inventory.count.perform") && <CountEntry key={`${entryLines.length}:${entryLines.filter((l) => l.recount).length}`} countId={count.id} lines={entryLines} locale={locale} />}
      {status === "IN_PROGRESS" && !can(role, "inventory.count.perform") && <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("inProgressNote")}</p>}

      {reviewing && (
        <form className="space-y-4">
          <input type="hidden" name="id" value={count.id} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Card className="py-4">
              <CardContent className="px-5">
                <p className="text-xs text-muted-foreground">{t("review.lines")}</p>
                <p className="tabular text-2xl font-semibold">{review.length}</p>
              </CardContent>
            </Card>
            <Card className="py-4">
              <CardContent className="px-5">
                <p className="text-xs text-muted-foreground">{t("review.differences")}</p>
                <p className="tabular text-2xl font-semibold">{differing.length}</p>
              </CardContent>
            </Card>
            <Card className="py-4">
              <CardContent className="px-5">
                <p className="text-xs text-muted-foreground">{t("review.netValue")}</p>
                <p className={`tabular text-2xl font-semibold ${netValue < 0 ? "text-destructive" : netValue > 0 ? "text-success" : ""}`}>{formatUSD(netValue)}</p>
              </CardContent>
            </Card>
          </div>

          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b py-4">
              <CardTitle className="text-base">{status === "PENDING_APPROVAL" ? t("review.title") : t("review.resultTitle")}</CardTitle>
              {status === "PENDING_APPROVAL" && <p className="text-sm text-muted-foreground">{t("review.hint")}</p>}
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  {status === "PENDING_APPROVAL" && <TableHead className="w-10" />}
                  <TableHead>{t("entry.bin")}</TableHead>
                  <TableHead>{t("entry.sku")}</TableHead>
                  <TableHead className="text-right">{t("review.system")}</TableHead>
                  <TableHead className="text-right">{t("entry.counted")}</TableHead>
                  <TableHead className="text-right">{t("review.variance")}</TableHead>
                  <TableHead className="text-right">{t("review.value")}</TableHead>
                  <TableHead className="text-right">{t("review.recounts")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {review.map(({ line, system, counted, variance, value }) => {
                  const differs = Math.abs(variance) > 0.0005;
                  return (
                    <TableRow key={line.id} className={differs ? "bg-warning/5" : undefined}>
                      {status === "PENDING_APPROVAL" && (
                        <TableCell>
                          <input type="checkbox" name="ids" value={line.id} aria-label={`${t("review.recountSelect")} ${line.sku.code} ${line.bin.code}`} className="size-[18px] cursor-pointer accent-[var(--primary)]" />
                        </TableCell>
                      )}
                      <TableCell className="font-mono text-xs font-semibold">{line.bin.code}</TableCell>
                      <TableCell>
                        <span className="font-mono font-medium">{line.sku.code}</span>
                        {!line.batch.isDefault && <span className="ml-2 font-mono text-[11px] text-muted-foreground">{line.batch.batchNo}</span>}
                      </TableCell>
                      <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(system, locale)}</TableCell>
                      <TableCell className="tabular text-right">{formatQuantity(counted, locale)}</TableCell>
                      <TableCell className={`tabular text-right font-semibold ${variance < 0 ? "text-destructive" : variance > 0 ? "text-success" : "text-muted-foreground"}`}>
                        {differs ? `${variance > 0 ? "+" : ""}${formatQuantity(variance, locale)}` : "—"}
                      </TableCell>
                      <TableCell className="tabular text-right text-muted-foreground">{differs ? formatUSD(value) : "—"}</TableCell>
                      <TableCell className="tabular text-right">{line.recountCount > 0 ? <Badge variant="outline">{line.recountCount}</Badge> : "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>

          {status === "PENDING_APPROVAL" && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
              {/* The FIRST submit button in the form is what the Enter key triggers, so it must be the harmless one
                  (a recount with nothing ticked just reports an error). Approve comes second in the markup and is
                  moved in front visually. */}
              <Button type="submit" formAction={requestRecountAction} variant="outline" size="lg" className="order-2">
                <RotateCcw aria-hidden />
                {t("recount")}
              </Button>
              <Button type="submit" formAction={approveCountAction} size="lg" className="order-1">
                <Check aria-hidden />
                {t("approve")}
              </Button>
              <p className="order-3 text-xs text-muted-foreground">{t("review.recountHint")}</p>
            </div>
          )}
        </form>
      )}

      {reviewing && status === "PENDING_APPROVAL" && (
        <form action={rejectCountAction} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <input type="hidden" name="id" value={count.id} />
          <div className="min-w-64 flex-1 space-y-1.5 sm:max-w-md">
            <label htmlFor="reject-reason" className="text-sm leading-none font-medium">{t("rejectionReason")}</label>
            <Input id="reject-reason" name="reason" maxLength={500} required autoComplete="off" />
          </div>
          <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
            <X aria-hidden />
            {t("reject")}
          </Button>
        </form>
      )}

      {!reviewing && status !== "IN_PROGRESS" && status !== "DRAFT" && (
        <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{status === "PENDING_APPROVAL" ? t("awaitingApproval") : t("closedNote")}</p>
      )}
    </div>
  );
}
