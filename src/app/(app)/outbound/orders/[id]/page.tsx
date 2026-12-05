import { Ban, Layers, PackageCheck, RefreshCw, Scissors, Tag, Undo2 } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDateOnlyDisplay, formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { lineNeed } from "@/lib/outbound/orders";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { PriorityBadge } from "../../_components/priority-badge";
import { SlaIndicator } from "../../_components/sla-indicator";
import { getAtRiskMinutes } from "../../_lib/sla";
import { EnterAdvances } from "@/components/forms/enter-advances";
import { allocateOrderAction, cancelOrderAction, closeOrderShortAction, createOrderWaveAction } from "../actions";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const OPEN_TASK = ["PENDING", "ASSIGNED", "IN_PROGRESS"];
const EARLY = ["PENDING", "ALLOCATED", "PARTIALLY_ALLOCATED", "BACKORDER", "PICKING"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.order"))("detailTitle") };
}

export default async function OrderPage({ params, searchParams }: Props) {
  const session = await requirePermission("outbound.view");
  const [{ id }, raw, t, tc, locale, atRiskMinutes] = await Promise.all([
    params,
    searchParams,
    getTranslations("outbound.order"),
    getTranslations("common"),
    getLocale(),
    getAtRiskMinutes(),
  ]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const order = await db.salesOrder.findUnique({
    where: { id },
    include: {
      salesChannel: { select: { name: true, code: true } },
      warehouse: { select: { code: true, name: true } },
      preferredCourier: { select: { code: true, name: true } },
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          sku: { select: { code: true, name: true, trackingType: true } },
          allocations: {
            orderBy: [{ allocatedAt: "asc" }, { id: "asc" }],
            take: 200,
            include: { bin: { select: { code: true } }, batch: { select: { batchNo: true, isDefault: true, expiryDate: true } }, pickTask: { select: { id: true } } },
          },
        },
      },
      pickTasks: {
        orderBy: [{ createdAt: "asc" }, { routeSequence: "asc" }],
        take: 300,
        include: { sku: { select: { code: true } }, bin: { select: { code: true } }, wave: { select: { id: true, waveNumber: true } }, assignedTo: { select: { name: true } } },
      },
      packages: { orderBy: { createdAt: "asc" }, include: { items: { select: { qty: true } }, shipment: { select: { shipmentNumber: true } } } },
      shipments: { orderBy: { createdAt: "asc" }, include: { courier: { select: { code: true, name: true } }, manifest: { select: { id: true, manifestNumber: true } } } },
      rmas: { orderBy: { createdAt: "desc" }, select: { id: true, rmaNumber: true, status: true } },
    },
  });
  if (!order || !hasWarehouseAccess(session.user, order.warehouseId)) notFound();

  const role = session.user.role;
  const canManage = can(role, "outbound.manage");
  const canPick = can(role, "outbound.pick");
  const canPack = can(role, "outbound.pack");
  const canShip = can(role, "outbound.ship");
  const canRma = can(role, "rma.view");
  const canNewReturn = can(role, "rma.intake") && (order.status === "SHIPPED" || order.status === "DELIVERED");
  const now = new Date();
  const status = order.status;
  const fmt = (v: { toString(): string }) => formatQuantity(v.toString(), locale);

  const need = order.lines.reduce((s, l) => s + lineNeed(l).toNumber(), 0);
  const allocated = order.lines.reduce((s, l) => s + l.qtyAllocated.toNumber(), 0);
  const picked = order.lines.reduce((s, l) => s + l.qtyPicked.toNumber(), 0);
  const packed = order.lines.reduce((s, l) => s + l.qtyPacked.toNumber(), 0);
  const shipped = order.lines.reduce((s, l) => s + l.qtyShipped.toNumber(), 0);

  const openTasks = order.pickTasks.filter((task) => OPEN_TASK.includes(task.status)).length;
  const unassigned = order.lines.flatMap((l) => l.allocations).filter((a) => a.status === "ACTIVE" && !a.pickTask).length;
  const early = EARLY.includes(status);
  const hasOpenNeed = order.lines.some((l) => lineNeed(l).gt(l.qtyAllocated));
  const activeShipment = order.shipments.find((s) => s.status !== "CANCELLED");

  const canReserve = canManage && early && hasOpenNeed;
  const canWave = canManage && (status === "ALLOCATED" || status === "PARTIALLY_ALLOCATED") && unassigned > 0;
  const canCancel = canManage && early && picked === 0;
  const canCloseShort = canManage && early && picked > 0 && openTasks === 0;

  const transition = (action: (formData: FormData) => Promise<void>, label: string, icon: React.ReactNode, variant: "default" | "outline" | "ghost" = "outline") => (
    <form action={action}>
      <input type="hidden" name="id" value={order.id} />
      <Button type="submit" variant={variant}>
        {icon}
        {label}
      </Button>
    </form>
  );

  const facts: [string, React.ReactNode][] = [
    [t("channel"), order.salesChannel.name],
    [t("externalOrderId"), <span key="x" className="font-mono">{order.externalOrderId}</span>],
    [t("orderedAt"), formatDateTime(order.orderedAt, locale)],
    [t("shipBy"), formatDateTime(order.slaDueAt, locale)],
    [t("warehouse"), `${order.warehouse.code} — ${order.warehouse.name}`],
    [t("preferredCourier"), order.preferredCourier ? `${order.preferredCourier.code} — ${order.preferredCourier.name}` : "—"],
    [t("shippingFee"), formatUSD(order.shippingFee)],
    [t("total"), formatUSD(order.totalAmount)],
  ];
  const shipTo = [order.shipToLine1, order.shipToLine2, [order.shipToPostalCode, order.shipToCity].filter(Boolean).join(" "), order.shipToMunicipality, order.shipToCountry].filter((part): part is string => !!part && part.trim() !== "");

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHeader
        title={<span className="font-mono">{order.orderNumber}</span>}
        description={order.customerName}
        back={{ href: "/outbound/orders", label: t("queueTitle") }}
        actions={
          <>
            <StatusBadge status={status} className="h-8 px-3 text-sm" />
            <PriorityBadge priority={order.priority} className="h-8 px-3 text-sm" />
            <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={status} shippedAt={order.shippedAt} className="h-8 px-3 text-sm" />
          </>
        }
      />
      <Notice searchParams={raw} />

      {(canReserve || canWave || canCloseShort || ((status === "PICKED" || status === "PACKING") && canPack) || (status === "PACKED" && !activeShipment && canShip)) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-4">
          {canReserve && transition(allocateOrderAction, t("actions.reserve"), <RefreshCw aria-hidden />, "default")}
          {canWave && transition(createOrderWaveAction, t("actions.createWave"), <Layers aria-hidden />)}
          {canCloseShort && transition(closeOrderShortAction, t("actions.closeShort"), <Scissors aria-hidden />)}
          {(status === "PICKED" || status === "PACKING") && canPack && (
            <Button asChild>
              <Link href={`/outbound/packing/${order.id}`}>
                <PackageCheck aria-hidden />
                {t("actions.pack")}
              </Link>
            </Button>
          )}
          {status === "PACKED" && !activeShipment && canShip && (
            <Button asChild>
              <Link href="/outbound/shipping">
                <Tag aria-hidden />
                {t("actions.label")}
              </Link>
            </Button>
          )}
          {canCloseShort && <p className="basis-full text-xs text-muted-foreground">{t("actions.closeShortHint")}</p>}
        </div>
      )}

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium">{value}</dd>
          </div>
        ))}
        {order.shippedAt && (
          <div>
            <dt className="text-xs text-muted-foreground">{t("shippedAt")}</dt>
            <dd className="mt-0.5 text-sm font-medium">{formatDateTime(order.shippedAt, locale)}</dd>
          </div>
        )}
        {order.notes && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{tc("notes")}</dt>
            <dd className="mt-0.5 text-sm">{order.notes}</dd>
          </div>
        )}
        {status === "CANCELLED" && order.cancelReason && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-muted-foreground">{t("cancelReason")}</dt>
            <dd className="mt-0.5 text-sm font-medium text-destructive">{order.cancelReason}</dd>
          </div>
        )}
      </dl>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="gap-3 py-5">
          <CardHeader className="px-5">
            <CardTitle className="text-base">{t("sections.shipTo")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5 px-5 text-sm">
            <p className="font-medium">{order.shipToName}</p>
            {shipTo.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {order.shipToPhone && <p className="text-muted-foreground">{order.shipToPhone}</p>}
          </CardContent>
        </Card>
        <Card className="gap-3 py-5">
          <CardHeader className="px-5">
            <CardTitle className="text-base">{t("sections.customer")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5 px-5 text-sm">
            <p className="font-medium">{order.customerName}</p>
            {order.customerEmail && <p>{order.customerEmail}</p>}
            {order.customerPhone && <p className="text-muted-foreground">{order.customerPhone}</p>}
          </CardContent>
        </Card>
      </div>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>{t("columns.sku")}</TableHead>
              <TableHead className="text-right">{t("columns.ordered")}</TableHead>
              <TableHead className="text-right">{t("columns.reserved")}</TableHead>
              <TableHead className="text-right">{t("columns.picked")}</TableHead>
              <TableHead className="text-right">{t("columns.packed")}</TableHead>
              <TableHead className="text-right">{t("columns.shipped")}</TableHead>
              <TableHead className="text-right">{t("columns.price")}</TableHead>
              <TableHead className="text-right">{t("columns.lineTotal")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line) => {
              const lineNeeded = lineNeed(line);
              return (
                <TableRow key={line.id}>
                  <TableCell className="tabular text-muted-foreground">{line.lineNo}</TableCell>
                  <TableCell>
                    <span className="font-mono font-medium">{line.sku.code}</span>
                    <span className="ml-2 text-muted-foreground">{line.sku.name}</span>
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {fmt(lineNeeded)}
                    {line.qtyCancelled.gt(0) && <span className="ml-1 text-xs text-muted-foreground">({t("cancelledQty", { qty: fmt(line.qtyCancelled) })})</span>}
                  </TableCell>
                  <TableCell className="tabular text-right">{fmt(line.qtyAllocated)}</TableCell>
                  <TableCell className="tabular text-right">{fmt(line.qtyPicked)}</TableCell>
                  <TableCell className="tabular text-right">{fmt(line.qtyPacked)}</TableCell>
                  <TableCell className="tabular text-right">{fmt(line.qtyShipped)}</TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatUSD(line.unitPrice)}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(line.lineTotal)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={2} className="font-medium">
                {tc("total")}
              </TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(need, locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(allocated, locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(picked, locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(packed, locale)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatQuantity(shipped, locale)}</TableCell>
              <TableCell />
              <TableCell className="tabular text-right font-medium">{formatUSD(order.totalAmount)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Card>

      {order.lines.some((l) => l.allocations.length > 0) && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sections.reservations")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("reservationsHint")}</p>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead>{t("columns.bin")}</TableHead>
                <TableHead>{t("columns.lot")}</TableHead>
                <TableHead>{t("columns.expiry")}</TableHead>
                <TableHead className="text-right">{t("columns.qty")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.lines.flatMap((line) =>
                line.allocations.map((allocation) => (
                  <TableRow key={allocation.id} className={allocation.status === "RELEASED" || allocation.status === "CANCELLED" ? "text-muted-foreground" : undefined}>
                    <TableCell className="font-mono font-medium">{line.sku.code}</TableCell>
                    <TableCell className="font-mono text-xs font-semibold">{allocation.bin.code}</TableCell>
                    <TableCell className="font-mono text-xs">{allocation.batch.isDefault ? "—" : allocation.batch.batchNo}</TableCell>
                    <TableCell className="text-sm">{allocation.batch.expiryDate ? formatDateOnlyDisplay(allocation.batch.expiryDate, locale) : "—"}</TableCell>
                    <TableCell className="tabular text-right">{fmt(allocation.qty)}</TableCell>
                    <TableCell>
                      <StatusBadge status={allocation.status} />
                    </TableCell>
                  </TableRow>
                )),
              )}
            </TableBody>
          </Table>
        </Card>
      )}

      {order.pickTasks.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sections.pickTasks")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.task")}</TableHead>
                <TableHead>{t("columns.wave")}</TableHead>
                <TableHead>{t("columns.sku")}</TableHead>
                <TableHead>{t("columns.bin")}</TableHead>
                <TableHead className="text-right">{t("columns.picked")}</TableHead>
                <TableHead className="text-right">{t("columns.short")}</TableHead>
                <TableHead>{t("columns.picker")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.pickTasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell className="font-mono text-xs">
                    {canPick && OPEN_TASK.includes(task.status) ? (
                      <Link href={`/outbound/picking/task/${task.id}`} className="font-medium text-primary hover:underline">
                        {task.taskNumber}
                      </Link>
                    ) : (
                      task.taskNumber
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {task.wave && canPick ? (
                      <Link href={`/outbound/picking/waves/${task.wave.id}`} className="text-primary hover:underline">
                        {task.wave.waveNumber}
                      </Link>
                    ) : (
                      (task.wave?.waveNumber ?? "—")
                    )}
                  </TableCell>
                  <TableCell className="font-mono font-medium">{task.sku.code}</TableCell>
                  <TableCell className="font-mono text-xs font-semibold">{task.bin.code}</TableCell>
                  <TableCell className="tabular text-right">
                    {fmt(task.qtyPicked)} / {fmt(task.qtyToPick)}
                  </TableCell>
                  <TableCell className={task.qtyShort.gt(0) ? "tabular text-right font-medium text-warning" : "tabular text-right text-muted-foreground"}>{task.qtyShort.gt(0) ? fmt(task.qtyShort) : "—"}</TableCell>
                  <TableCell className="text-sm">{task.assignedTo?.name ?? "—"}</TableCell>
                  <TableCell>
                    <StatusBadge status={task.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {order.packages.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sections.cartons")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.carton")}</TableHead>
                <TableHead className="text-right">{t("columns.units")}</TableHead>
                <TableHead className="text-right">{t("columns.weight")}</TableHead>
                <TableHead>{t("columns.size")}</TableHead>
                <TableHead>{t("columns.shipment")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.packages.map((pkg) => (
                <TableRow key={pkg.id}>
                  <TableCell className="font-mono text-xs font-medium">{pkg.packageNumber}</TableCell>
                  <TableCell className="tabular text-right">{formatQuantity(pkg.items.reduce((s, i) => s + i.qty.toNumber(), 0), locale)}</TableCell>
                  <TableCell className="tabular text-right">{pkg.weightKg ? `${fmt(pkg.weightKg)} kg` : "—"}</TableCell>
                  <TableCell className="tabular text-sm">
                    {pkg.lengthCm && pkg.widthCm && pkg.heightCm ? `${fmt(pkg.lengthCm)} × ${fmt(pkg.widthCm)} × ${fmt(pkg.heightCm)} cm` : "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{pkg.shipment?.shipmentNumber ?? "—"}</TableCell>
                  <TableCell>
                    <StatusBadge status={pkg.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {order.shipments.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("sections.shipments")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.shipment")}</TableHead>
                <TableHead>{t("columns.courier")}</TableHead>
                <TableHead>{t("columns.awb")}</TableHead>
                <TableHead>{t("columns.manifest")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.shipments.map((shipment) => (
                <TableRow key={shipment.id}>
                  <TableCell className="font-mono text-xs font-medium">{shipment.shipmentNumber}</TableCell>
                  <TableCell className="text-sm">{shipment.courier.name}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {shipment.awbNumber && canShip && shipment.status !== "CANCELLED" ? (
                      <Link href={`/outbound/shipping/${shipment.id}/label`} className="font-medium text-primary hover:underline">
                        {shipment.awbNumber}
                      </Link>
                    ) : (
                      (shipment.awbNumber ?? "—")
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {shipment.manifest && canShip ? (
                      <Link href={`/outbound/manifests/${shipment.manifest.id}`} className="text-primary hover:underline">
                        {shipment.manifest.manifestNumber}
                      </Link>
                    ) : (
                      (shipment.manifest?.manifestNumber ?? "—")
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={shipment.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {(order.rmas.length > 0 || canNewReturn) && (
        <Card className="gap-3 py-5">
          <CardHeader className="px-5">
            <CardTitle className="text-base">{t("sections.returns")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 px-5">
            {canNewReturn && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/returns/new?order=${order.id}`}>
                  <Undo2 aria-hidden />
                  {t("actions.newReturn")}
                </Link>
              </Button>
            )}
            <ul className="divide-y">
              {order.rmas.map((rma) => (
                <li key={rma.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  {canRma ? (
                    <Link href={`/returns/${rma.id}`} className="font-mono font-medium text-primary hover:underline">
                      {rma.rmaNumber}
                    </Link>
                  ) : (
                    <span className="font-mono font-medium">{rma.rmaNumber}</span>
                  )}
                  <StatusBadge status={rma.status} />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {canCancel && (
        <form action={cancelOrderAction} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <input type="hidden" name="id" value={order.id} />
          {/* Cancelling is final: Enter in the reason box must not do it, only the button. */}
          <EnterAdvances className="min-w-64 flex-1 space-y-1.5 sm:max-w-md">
            <label htmlFor="cancel-reason" className="text-sm leading-none font-medium">
              {t("cancelReason")}
            </label>
            <Input id="cancel-reason" name="reason" maxLength={500} required autoComplete="off" />
            <p className="text-xs text-muted-foreground">{t("cancelHint")}</p>
          </EnterAdvances>
          <Button type="submit" variant="ghost" className="text-destructive hover:text-destructive">
            <Ban aria-hidden />
            {t("actions.cancel")}
          </Button>
        </form>
      )}
    </div>
  );
}
