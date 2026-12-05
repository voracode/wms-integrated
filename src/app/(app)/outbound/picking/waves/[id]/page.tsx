import { Ban, MapPin, Send } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { binVisits, groupByBin, routeOrder } from "@/lib/outbound/route";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { cancelWaveAction, releaseWaveAction } from "../../actions";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const OPEN_TASK = ["PENDING", "ASSIGNED", "IN_PROGRESS"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.picking"))("waveTitle") };
}

export default async function WavePage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.pick");
  const [{ id }, raw, t, tStrategy, locale] = await Promise.all([params, searchParams, getTranslations("outbound.picking"), getTranslations("outbound.strategy"), getLocale()]);
  if (!isUuid(id)) notFound();

  const wave = await getDb().pickWave.findUnique({
    where: { id },
    include: {
      warehouse: { select: { code: true, name: true } },
      createdBy: { select: { name: true } },
      tasks: {
        orderBy: [{ routeSequence: "asc" }, { id: "asc" }],
        take: 1000,
        include: {
          sku: { select: { code: true, name: true } },
          bin: { select: { code: true } },
          salesOrder: { select: { id: true, orderNumber: true } },
          assignedTo: { select: { name: true } },
        },
      },
    },
  });
  if (!wave || !hasWarehouseAccess(session.user, wave.warehouseId)) notFound();

  const role = session.user.role;
  const canManage = can(role, "outbound.manage");
  const fmt = (v: { toString(): string }) => formatQuantity(v.toString(), locale);

  const live = wave.tasks.filter((task) => task.status !== "CANCELLED");
  const done = live.filter((task) => task.status === "COMPLETED" || task.status === "SHORT_PICKED");
  const picks = live.filter((task) => task.qtyPicked.gt(0) || task.status === "COMPLETED" || task.status === "SHORT_PICKED").length;
  const unitsToPick = live.reduce((s, task) => s + task.qtyToPick.toNumber(), 0);
  const unitsPicked = live.reduce((s, task) => s + task.qtyPicked.toNumber(), 0);
  const unitsShort = live.reduce((s, task) => s + task.qtyShort.toNumber(), 0);
  const orders = new Set(live.map((task) => task.salesOrderId)).size;
  const pct = live.length > 0 ? Math.round((done.length / live.length) * 100) : 0;

  // The walking route, one stop per bin visit.
  const route = routeOrder(wave.tasks.map((task) => ({ task, id: task.id, binCode: task.bin.code, pickSequence: task.routeSequence })));
  const visits = groupByBin(route);
  const liveVisits = binVisits(routeOrder(live.map((task) => ({ id: task.id, binCode: task.bin.code, pickSequence: task.routeSequence }))));

  const canRelease = canManage && wave.status === "OPEN";
  const canCancel = canManage && (wave.status === "OPEN" || wave.status === "RELEASED" || wave.status === "IN_PROGRESS") && picks === 0;

  const transition = (action: (formData: FormData) => Promise<void>, label: string, icon: React.ReactNode, variant: "default" | "ghost", danger = false) => (
    <form action={action}>
      <input type="hidden" name="id" value={wave.id} />
      <Button type="submit" variant={variant} className={danger ? "text-destructive hover:text-destructive" : undefined}>
        {icon}
        {label}
      </Button>
    </form>
  );

  const facts: [string, React.ReactNode][] = [
    [t("columns.strategy"), tStrategy(wave.strategy)],
    [t("facts.orders"), String(orders)],
    [t("facts.stops"), String(liveVisits)],
    [t("facts.units"), `${formatQuantity(unitsPicked, locale)} / ${formatQuantity(unitsToPick, locale)}`],
    [t("facts.short"), unitsShort > 0 ? formatQuantity(unitsShort, locale) : "—"],
    [t("facts.createdBy"), wave.createdBy?.name ?? "—"],
    [t("columns.created"), formatDateTime(wave.createdAt, locale)],
    [t("facts.released"), wave.releasedAt ? formatDateTime(wave.releasedAt, locale) : "—"],
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHeader
        title={<span className="font-mono">{wave.waveNumber}</span>}
        description={`${wave.warehouse.name}${wave.notes ? ` · ${wave.notes}` : ""}`}
        back={{ href: "/outbound/picking", label: t("title") }}
        actions={
          <>
            <StatusBadge status={wave.status} className="h-8 px-3 text-sm" />
            {canRelease && transition(releaseWaveAction, t("release"), <Send aria-hidden />, "default")}
            {canCancel && transition(cancelWaveAction, t("cancelWave"), <Ban aria-hidden />, "ghost", true)}
          </>
        }
      />
      <Notice searchParams={raw} />

      {canRelease && <p className="rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-sm text-warning">{t("releaseHint")}</p>}

      <section aria-label={t("progress")} className="space-y-3 rounded-xl border bg-card p-5">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">{t("progress")}</span>
          <span className="tabular text-muted-foreground">{t("tasksDone", { done: done.length, total: live.length })}</span>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("progress")}>
          <div className="h-full rounded-full bg-brand-teal" style={{ width: `${pct}%` }} />
        </div>
        <dl className="grid gap-x-8 gap-y-3 pt-2 sm:grid-cols-2 lg:grid-cols-4">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 text-sm font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="route-title" className="space-y-3">
        <div>
          <h2 id="route-title" className="text-base font-semibold">
            {t("routeTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("routeHint")}</p>
        </div>

        {visits.length === 0 ? (
          <p className="rounded-xl border bg-card p-5 text-center text-sm text-muted-foreground">{t("noTasks")}</p>
        ) : (
          <ol className="space-y-3">
            {visits.map((visit, index) => (
              <li key={`${visit.binCode}-${visit.stops[0]?.id ?? index}`} className="overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center gap-3 border-b bg-muted/40 px-4 py-2.5">
                  <span className="grid size-7 place-items-center rounded-full bg-brand-teal/15 text-xs font-semibold tabular text-brand-teal">{index + 1}</span>
                  <span className="flex items-center gap-1.5 font-mono text-lg font-bold">
                    <MapPin className="size-4 text-brand-teal" aria-hidden />
                    {visit.binCode}
                  </span>
                  <span className="text-xs text-muted-foreground">{t("visitTasks", { count: visit.stops.length })}</span>
                </div>
                <ul className="divide-y">
                  {visit.stops.map(({ task }) => {
                    const open = OPEN_TASK.includes(task.status);
                    return (
                      <li key={task.id} className={task.status === "CANCELLED" ? "flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-muted-foreground" : "flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5"}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">
                            <span className="font-mono font-medium">{task.sku.code}</span>
                            <span className="tabular ml-2 font-semibold">
                              {fmt(task.qtyPicked)} / {fmt(task.qtyToPick)}
                            </span>
                            {task.qtyShort.gt(0) && <span className="ml-2 text-xs font-medium text-warning">{t("shortBy", { qty: fmt(task.qtyShort) })}</span>}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {task.sku.name} ·{" "}
                            <Link href={`/outbound/orders/${task.salesOrder.id}`} className="font-mono text-primary hover:underline">
                              {task.salesOrder.orderNumber}
                            </Link>
                            {task.assignedTo && ` · ${task.assignedTo.name}`}
                          </p>
                        </div>
                        <StatusBadge status={task.status} />
                        {open && wave.status !== "OPEN" && (
                          <Button asChild size="sm" variant="outline" className="min-h-11">
                            <Link href={`/outbound/picking/task/${task.id}`}>{t("open")}</Link>
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
