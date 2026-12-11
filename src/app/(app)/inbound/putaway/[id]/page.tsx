import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { decodeReason } from "@/lib/inbound/putaway-engine";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { PutawayScanner } from "./putaway-scanner";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.putaway"))("taskTitle") };
}

export default async function PutawayTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("inbound.view");
  const [{ id }, t, locale] = await Promise.all([params, getTranslations("inbound.putaway"), getLocale()]);
  if (!isUuid(id)) notFound();

  const task = await getDb().putawayTask.findUnique({
    where: { id },
    include: {
      sku: { select: { code: true, name: true, baseUom: true } },
      batch: { select: { batchNo: true, isDefault: true, expiryDate: true } },
      fromBin: { select: { code: true } },
      suggestedBin: { select: { code: true } },
      actualBin: { select: { code: true } },
      assignedTo: { select: { name: true } },
      goodsReceiptLine: { select: { goodsReceipt: { select: { id: true, grnNumber: true } } } },
    },
  });
  if (!task || !hasWarehouseAccess(session.user, task.warehouseId)) notFound();

  const open = task.status === "PENDING" || task.status === "IN_PROGRESS";
  const canPutaway = can(session.user.role, "inbound.putaway");
  const grn = task.goodsReceiptLine?.goodsReceipt;

  const reason = decodeReason(task.suggestionReason);
  const reasonText = !reason
    ? ""
    : t.has(`reasons.${reason.code}` as never)
      ? (t as unknown as (k: string, v?: object) => string)(`reasons.${reason.code}`, { rule: reason.ruleName ?? "" })
      : (task.suggestionReason ?? "");

  const facts: [string, React.ReactNode][] = [
    [t("quantity"), `${formatQuantity(task.qty.toString(), locale)} ${task.sku.baseUom}`],
    [t("stockStatus"), <StatusBadge key="s" status={task.stockStatus} />],
    [t("from"), <span key="f" className="font-mono">{task.fromBin?.code ?? "—"}</span>],
    [t("receipt"), grn ? <Link key="g" href={`/inbound/receiving/${grn.id}`} className="font-mono text-primary hover:underline">{grn.grnNumber}</Link> : "—"],
  ];
  if (!task.batch.isDefault) {
    facts.push([t("batch"), <span key="b" className="font-mono">{task.batch.batchNo}{task.batch.expiryDate ? ` · ${formatDateOnlyDisplay(task.batch.expiryDate, locale)}` : ""}</span>]);
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader
        title={
          <span>
            <span className="font-mono">{task.sku.code}</span>
          </span>
        }
        description={task.sku.name}
        back={{ href: "/inbound/putaway", label: t("title") }}
        actions={<StatusBadge status={task.status} className="h-8 px-3 text-sm" />}
      />

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border bg-card p-5">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      {open && canPutaway && <PutawayScanner taskId={task.id} skuCode={task.sku.code} suggestedBin={task.suggestedBin?.code ?? null} reasonText={reasonText} />}

      {open && !canPutaway && (
        <div className="rounded-xl border bg-card p-5 text-center">
          <p className="text-xs text-muted-foreground">{t("goTo")}</p>
          <p className="mt-1 font-mono text-2xl font-bold">{task.suggestedBin?.code ?? t("reasons.no_location")}</p>
          {reasonText && <p className="mt-1 text-sm text-muted-foreground">{reasonText}</p>}
        </div>
      )}

      {!open && (
        <div className="space-y-3 rounded-xl border bg-card p-5 text-center">
          <p className="text-sm text-muted-foreground">
            {task.status === "COMPLETED" ? t("storedIn") : t("cancelled")}
          </p>
          {task.actualBin && <p className="font-mono text-2xl font-bold">{task.actualBin.code}</p>}
          {task.completedAt && <p className="text-xs text-muted-foreground">{formatDate(task.completedAt, locale)}{task.assignedTo ? ` · ${task.assignedTo.name}` : ""}</p>}
          <Button asChild variant="outline">
            <Link href="/inbound/putaway">{t("title")}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
