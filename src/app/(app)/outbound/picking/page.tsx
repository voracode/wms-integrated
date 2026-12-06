import { Footprints, Layers, Play } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { WAVE_LIMITS } from "@/lib/outbound/picking";
import { PRIORITY_RANK } from "@/lib/outbound/sla";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { getAtRiskMinutes } from "../_lib/sla";
import { createWaveAction, startPickingAction } from "./actions";
import { WaveOrderPicker, type WavableOrder } from "./wave-order-picker";

const STRATEGIES = ["SINGLE_ORDER", "BATCH", "WAVE"] as const;
const OPEN_TASK = ["ASSIGNED", "IN_PROGRESS"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.picking"))("title") };
}

export default async function PickingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("outbound.pick");
  const raw = await searchParams;
  const [t, tc, tStrategy, locale, scope, atRiskMinutes] = await Promise.all([
    getTranslations("outbound.picking"),
    getTranslations("common"),
    getTranslations("outbound.strategy"),
    getLocale(),
    getWarehouseScope(),
    getAtRiskMinutes(),
  ]);
  const canManage = can(session.user.role, "outbound.manage");
  const multi = scope.ids.length > 1;
  const db = getDb();
  const now = new Date();

  const [mine, waiting] = await Promise.all([
    db.pickTask.findMany({
      where: { warehouseId: { in: scope.ids }, assignedToId: session.user.id, status: { in: [...OPEN_TASK] }, wave: { status: { in: ["RELEASED", "IN_PROGRESS"] } } },
      orderBy: [{ wave: { releasedAt: "asc" } }, { routeSequence: "asc" }],
      take: 50,
      include: { sku: { select: { code: true, name: true } }, bin: { select: { code: true } }, salesOrder: { select: { orderNumber: true } } },
    }),
    db.pickTask.count({ where: { warehouseId: { in: scope.ids }, status: "PENDING", assignedToId: null, wave: { status: { in: ["RELEASED", "IN_PROGRESS"] } } } }),
  ]);

  const waves = canManage
    ? await db.pickWave.findMany({
        where: { warehouseId: { in: scope.ids } },
        orderBy: [{ createdAt: "desc" }],
        take: 40,
        include: { warehouse: { select: { code: true } } },
      })
    : [];
  // Progress per wave in two aggregate queries instead of loading every task of 40 waves on each refresh.
  const waveIds = waves.map((w) => w.id);
  const doneByWave = waveIds.length === 0 ? [] : await db.pickTask.groupBy({ by: ["waveId", "status"], where: { waveId: { in: waveIds } }, _count: { _all: true } });
  const ordersByWave = waveIds.length === 0 ? [] : await db.pickTask.groupBy({ by: ["waveId", "salesOrderId"], where: { waveId: { in: waveIds } } });

  // Orders that are waiting to be picked: reserved, but no pick task covers the reservation yet.
  let wavable: WavableOrder[] = [];
  if (canManage && scope.current) {
    const candidates = await db.salesOrder.findMany({
      where: {
        warehouseId: scope.current.id,
        status: { in: ["ALLOCATED", "PARTIALLY_ALLOCATED"] },
        lines: { some: { allocations: { some: { status: "ACTIVE", pickTask: { is: null } } } } },
      },
      orderBy: [{ slaDueAt: "asc" }, { id: "asc" }],
      take: 100,
      select: {
        id: true, orderNumber: true, customerName: true, priority: true, status: true, slaDueAt: true,
        lines: { select: { allocations: { where: { status: "ACTIVE", pickTask: { is: null } }, select: { qty: true } } } },
      },
    });
    wavable = candidates
      .sort((a, b) => a.slaDueAt.getTime() - b.slaDueAt.getTime() || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id.localeCompare(b.id))
      .slice(0, 100)
      .map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        priority: o.priority,
        status: o.status,
        slaDueAt: o.slaDueAt,
        units: formatQuantity(o.lines.flatMap((l) => l.allocations).reduce((s, a) => s + a.qty.toNumber(), 0), locale),
      }));
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <Card className="dash-rise items-center gap-4 border-2 border-brand-teal/40 bg-gradient-to-br from-brand-teal/10 to-card py-8 text-center [--i:1]">
        <CardContent className="w-full max-w-md space-y-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t("waitingTasks", { count: waiting + mine.length })}
          </p>
          <form action={startPickingAction}>
            <Button type="submit" size="lg" className="h-16 w-full text-lg">
              <Play className="size-6" aria-hidden />
              {mine.length > 0 ? t("continuePicking") : t("startPicking")}
            </Button>
          </form>
        </CardContent>
      </Card>

      {mine.length > 0 && (
        <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("myTasks")}</CardTitle>
          </CardHeader>
          <ul className="divide-y">
            {mine.map((task) => (
              <li key={task.id} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    <span className="mr-2 font-mono text-base font-bold text-brand-teal">{task.bin.code}</span>
                    <span className="font-mono font-medium">{task.sku.code}</span>
                    <span className="tabular ml-2 font-semibold">× {formatQuantity(task.qtyToPick.sub(task.qtyPicked).toString(), locale)}</span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {task.sku.name} · {task.salesOrder.orderNumber}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline" className="min-h-11">
                  <Link href={`/outbound/picking/task/${task.id}`}>{t("open")}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {canManage && (
        <section aria-labelledby="waves-title" className="space-y-6">
          <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:3]">
            <CardHeader className="border-b py-4">
              <CardTitle id="waves-title" className="flex items-center gap-2 text-base">
                <Layers className="size-4 text-brand-teal" aria-hidden />
                {t("wavesTitle")}
              </CardTitle>
            </CardHeader>
            {waves.length === 0 ? (
              <EmptyState icon={Footprints} title={t("noWaves")} description={t("noWavesHint")} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("columns.wave")}</TableHead>
                    <TableHead>{t("columns.strategy")}</TableHead>
                    <TableHead>{tc("status")}</TableHead>
                    <TableHead className="text-right">{t("columns.orders")}</TableHead>
                    <TableHead className="min-w-36">{t("columns.progress")}</TableHead>
                    <TableHead>{t("columns.created")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {waves.map((wave) => {
                    const counts = doneByWave.filter((row) => row.waveId === wave.id && row.status !== "CANCELLED");
                    const live = { length: counts.reduce((sum, row) => sum + row._count._all, 0) };
                    const done = counts.filter((row) => row.status === "COMPLETED" || row.status === "SHORT_PICKED").reduce((sum, row) => sum + row._count._all, 0);
                    const pct = live.length > 0 ? Math.round((done / live.length) * 100) : 0;
                    const orderCount = ordersByWave.filter((row) => row.waveId === wave.id).length;
                    return (
                      <TableRow key={wave.id}>
                        <TableCell>
                          <Link href={`/outbound/picking/waves/${wave.id}`} className="font-mono font-medium text-primary hover:underline">
                            {wave.waveNumber}
                          </Link>
                          {multi && <span className="ml-2 font-mono text-xs text-muted-foreground">{wave.warehouse.code}</span>}
                        </TableCell>
                        <TableCell className="text-sm">{tStrategy(wave.strategy)}</TableCell>
                        <TableCell>
                          <StatusBadge status={wave.status} />
                        </TableCell>
                        <TableCell className="tabular text-right">{orderCount}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("columns.progress")}>
                              <div className="h-full rounded-full bg-brand-teal" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="tabular text-xs text-muted-foreground">
                              {done}/{live.length}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{formatDateTime(wave.createdAt, locale)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>

          {scope.current ? (
            <ActionForm action={createWaveAction} hidden={{ warehouseId: scope.current.id }} submitLabel={t("createWave")}>
              <FormSection title={t("createWaveTitle")} description={t("createWaveHint", { warehouse: scope.current.name })} columns={1}>
                <FieldSelect
                  name="strategy"
                  label={t("strategy")}
                  required
                  defaultValue="WAVE"
                  options={STRATEGIES.map((s) => ({ value: s, label: `${tStrategy(s)} · ${t("strategyLimit", { max: WAVE_LIMITS[s] })}` }))}
                />
                <WaveOrderPicker orders={wavable} now={now} atRiskMinutes={atRiskMinutes} />
                <FieldTextarea name="notes" label={tc("notes")} rows={2} />
              </FormSection>
            </ActionForm>
          ) : (
            <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("selectWarehouse")}</p>
          )}
        </section>
      )}
    </div>
  );
}
