import { MapPin, Play } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { startTaskAction } from "../../actions";
import { PickScanner } from "./pick-scanner";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const OPEN_TASK = ["PENDING", "ASSIGNED", "IN_PROGRESS"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.picking"))("taskTitle") };
}

export default async function PickTaskPage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.pick");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("outbound.picking"), getLocale()]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const task = await db.pickTask.findUnique({
    where: { id },
    include: {
      sku: { select: { code: true, name: true, baseUom: true, trackingType: true, barcodes: { select: { barcode: true }, take: 50 } } },
      batch: { select: { batchNo: true, isDefault: true, expiryDate: true } },
      bin: { select: { code: true, barcode: true } },
      wave: { select: { id: true, waveNumber: true, status: true } },
      salesOrder: { select: { orderNumber: true } },
      assignedTo: { select: { name: true } },
    },
  });
  if (!task || !hasWarehouseAccess(session.user, task.warehouseId)) notFound();

  // Where this stop sits on the walk: its position among the wave's live tasks.
  const [position, total] = task.waveId
    ? await Promise.all([
        db.pickTask.count({ where: { waveId: task.waveId, status: { not: "CANCELLED" }, routeSequence: { lte: task.routeSequence } } }),
        db.pickTask.count({ where: { waveId: task.waveId, status: { not: "CANCELLED" } } }),
      ])
    : [0, 0];

  const role = session.user.role;
  const isManager = role === "WAREHOUSE_MANAGER" || role === "SUPER_ADMIN";
  const open = OPEN_TASK.includes(task.status);
  const waveLive = task.wave?.status === "RELEASED" || task.wave?.status === "IN_PROGRESS";
  const mine = task.assignedToId === session.user.id;
  const takenByOther = !!task.assignedToId && !mine;
  const remaining = task.qtyToPick.sub(task.qtyPicked);
  const fmt = (v: { toString(): string }) => formatQuantity(v.toString(), locale);

  const lot = task.batch.isDefault ? null : task.batch.batchNo;
  const expiry = task.batch.expiryDate ? formatDateOnlyDisplay(task.batch.expiryDate, locale) : null;

  const startForm = (label: string) => (
    <form action={startTaskAction}>
      <input type="hidden" name="id" value={task.id} />
      <Button type="submit" size="lg" className="h-14 w-full text-base">
        <Play className="size-5" aria-hidden />
        {label}
      </Button>
    </form>
  );

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <PageHeader
        title={<span className="font-mono">{task.taskNumber}</span>}
        description={t("forOrder", { order: task.salesOrder.orderNumber })}
        back={task.wave ? { href: `/outbound/picking/waves/${task.wave.id}`, label: task.wave.waveNumber } : { href: "/outbound/picking", label: t("title") }}
        actions={<StatusBadge status={task.status} className="h-8 px-3 text-sm" />}
      />
      <Notice searchParams={raw} />

      <div className="rounded-xl border-2 border-brand-teal/50 bg-brand-teal/5 p-5 text-center">
        <p className="flex items-center justify-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <MapPin className="size-3.5" aria-hidden />
          {t("task.goTo")}
        </p>
        <p className="mt-1 font-mono text-5xl font-bold tracking-tight break-all">{task.bin.code}</p>
        {total > 0 && <p className="mt-2 text-sm text-muted-foreground tabular">{t("task.routePosition", { position, total })}</p>}
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border bg-card p-5">
        <div className="col-span-2">
          <dt className="text-xs text-muted-foreground">{t("task.item")}</dt>
          <dd className="mt-0.5">
            <span className="font-mono text-2xl font-bold">{task.sku.code}</span>
            <span className="mt-0.5 block text-sm text-muted-foreground">{task.sku.name}</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("task.quantity")}</dt>
          <dd className="tabular mt-0.5 text-3xl font-bold">
            {fmt(remaining)} <span className="text-base font-medium text-muted-foreground">{task.sku.baseUom}</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("task.lot")}</dt>
          <dd className="mt-0.5 text-sm font-medium">
            {lot ? <span className="font-mono">{lot}</span> : "—"}
            {expiry && <span className="block text-xs text-muted-foreground">{t("task.expires", { date: expiry })}</span>}
          </dd>
        </div>
        {task.sku.trackingType === "SERIAL" && (
          <div className="col-span-2 rounded-lg bg-warning/10 px-3 py-2 text-sm font-medium text-warning">{t("task.serialNote")}</div>
        )}
      </dl>

      {open && waveLive && !takenByOther && task.status === "PENDING" && startForm(t("task.start"))}

      {open && waveLive && !takenByOther && task.status !== "PENDING" && (
        <PickScanner
          key={task.id}
          taskId={task.id}
          binCode={task.bin.code}
          binBarcode={task.bin.barcode}
          skuCode={task.sku.code}
          skuBarcodes={task.sku.barcodes.map((b) => b.barcode)}
          remaining={remaining.toNumber()}
          tracking={task.sku.trackingType}
          locale={locale}
        />
      )}

      {open && waveLive && takenByOther && (
        <div className="space-y-3 rounded-xl border border-warning/35 bg-warning/10 p-5 text-center">
          <p className="text-sm font-medium text-warning">{t("task.takenBy", { name: task.assignedTo?.name ?? "—" })}</p>
          {isManager && startForm(t("task.takeOver"))}
        </div>
      )}

      {open && !waveLive && <p className="rounded-xl border bg-card p-5 text-center text-sm text-muted-foreground">{t("task.waveNotReleased")}</p>}

      {!open && (
        <div className="space-y-3 rounded-xl border bg-card p-5 text-center">
          <p className="text-sm text-muted-foreground">
            {task.status === "CANCELLED" ? t("task.cancelled") : task.status === "SHORT_PICKED" ? t("task.shortPicked", { picked: fmt(task.qtyPicked), short: fmt(task.qtyShort) }) : t("task.picked", { qty: fmt(task.qtyPicked) })}
          </p>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/outbound/picking">{t("title")}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
