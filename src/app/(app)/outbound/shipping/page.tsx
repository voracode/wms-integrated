import { Printer, Truck } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { clampPage, pageWindow, parseListParams, type ListConfig, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { ShipmentStatus, type Prisma } from "@/generated/prisma/client";

import { PriorityBadge } from "../_components/priority-badge";
import { SlaIndicator } from "../_components/sla-indicator";
import { getAtRiskMinutes } from "../_lib/sla";
import { createShipmentAction } from "./actions";
import { CreateShipmentForm } from "./create-shipment-form";

const BASE = "/outbound/shipping";
const CONFIG: ListConfig = {
  sortKeys: ["shipmentNumber", "awbNumber", "status", "createdAt"],
  defaultSort: "createdAt",
  defaultDir: "desc",
  filterKeys: ["status", "courier"],
};

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.shipping"))("title") };
}

export default async function ShippingPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("outbound.ship");
  const raw = await searchParams;
  const [t, tc, tStatus, locale, scope, atRiskMinutes] = await Promise.all([
    getTranslations("outbound.shipping"),
    getTranslations("common"),
    getTranslations("status"),
    getLocale(),
    getWarehouseScope(),
    getAtRiskMinutes(),
  ]);

  const parsed = parseListParams(raw, CONFIG);
  const { q, filters } = parsed;
  const like = { contains: q, mode: "insensitive" as const };
  const status = (Object.values(ShipmentStatus) as string[]).includes(filters.status ?? "") ? (filters.status as ShipmentStatus) : undefined;
  const where: Prisma.ShipmentWhereInput = {
    AND: [
      { warehouseId: { in: scope.ids } },
      ...(q ? [{ OR: [{ awbNumber: like }, { shipmentNumber: like }, { salesOrder: { orderNumber: like } }] }] : []),
      ...(status ? [{ status }] : []),
      ...(isUuid(filters.courier) ? [{ courierId: filters.courier }] : []),
    ],
  };

  const db = getDb();
  const now = new Date();
  const [ready, couriers, total] = await Promise.all([
    db.salesOrder.findMany({
      where: { warehouseId: { in: scope.ids }, status: "PACKED", shipments: { none: { status: { not: "CANCELLED" } } } },
      orderBy: [{ slaDueAt: "asc" }, { orderNumber: "asc" }],
      take: 100,
      include: { packages: { where: { status: "PACKED" }, select: { weightKg: true } } },
    }),
    db.courier.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, serviceLevels: true } }),
    db.shipment.count({ where }),
  ]);
  const params = { ...parsed, page: clampPage(parsed.page, total, parsed.pageSize) };
  const shipments = await db.shipment.findMany({
    where,
    orderBy: [{ [params.sort]: params.dir }, { shipmentNumber: "desc" }],
    ...pageWindow(params),
    include: {
      courier: { select: { code: true, name: true } },
      salesOrder: { select: { id: true, orderNumber: true } },
      manifest: { select: { id: true, manifestNumber: true } },
      _count: { select: { packages: true } },
    },
  });

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={CONFIG} />;
  const filtered = !!q || Object.keys(filters).length > 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("readyTitle")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("readyHint")}</p>
        </CardHeader>
        {ready.length === 0 ? (
          <EmptyState icon={Truck} title={t("readyEmpty")} description={t("readyEmptyHint")} />
        ) : (
          <ul className="divide-y">
            {ready.map((order) => {
              const weight = order.packages.reduce((sum, p) => sum + (p.weightKg?.toNumber() ?? 0), 0);
              return (
                <li key={order.id} className="flex flex-wrap items-end gap-x-4 gap-y-3 px-5 py-3">
                  <div className="min-w-0 flex-1 basis-56 space-y-1">
                    <p className="truncate text-sm">
                      <Link href={`/outbound/orders/${order.id}`} className="font-mono font-medium text-primary hover:underline">
                        {order.orderNumber}
                      </Link>
                      <span className="ml-2 text-muted-foreground">{order.customerName}</span>
                    </p>
                    <p className="tabular truncate text-xs text-muted-foreground">
                      {t("parcels", { count: order.packages.length })}
                      {weight > 0 && ` · ${formatQuantity(weight, locale)} kg`}
                      {` · ${order.shipToCity ?? order.shipToLine1}`}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <PriorityBadge priority={order.priority} />
                      <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={order.status} shippedAt={order.shippedAt} />
                    </div>
                  </div>
                  <CreateShipmentForm action={createShipmentAction} orderId={order.id} orderNumber={order.orderNumber} couriers={couriers} preferredCourierId={order.preferredCourierId} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("shipmentsTitle")}</CardTitle>
        </CardHeader>
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "status", label: tc("status"), options: Object.values(ShipmentStatus).map((s) => ({ value: s, label: tStatus(s) })) },
              { name: "courier", label: t("courier"), options: couriers.map((c) => ({ value: c.id, label: c.name })) },
            ]}
          />
        </div>

        {shipments.length === 0 ? (
          <EmptyState icon={Truck} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.shipment"), "shipmentNumber")}
                {sort(t("columns.awb"), "awbNumber")}
                <TableHead>{t("columns.order")}</TableHead>
                <TableHead>{t("courier")}</TableHead>
                <TableHead className="text-right">{t("columns.parcels")}</TableHead>
                <TableHead>{t("columns.manifest")}</TableHead>
                {sort(tc("status"), "status")}
                {sort(t("columns.created"), "createdAt")}
                <TableHead>
                  <span className="sr-only">{tc("actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shipments.map((shipment) => (
                <TableRow key={shipment.id}>
                  <TableCell className="font-mono text-xs font-medium">{shipment.shipmentNumber}</TableCell>
                  <TableCell className="font-mono text-xs">{shipment.awbNumber ?? "—"}</TableCell>
                  <TableCell>
                    <Link href={`/outbound/orders/${shipment.salesOrder.id}`} className="font-mono text-xs text-primary hover:underline">
                      {shipment.salesOrder.orderNumber}
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm">
                    {shipment.courier.name}
                    {shipment.serviceLevel && <span className="block text-xs text-muted-foreground">{shipment.serviceLevel}</span>}
                  </TableCell>
                  <TableCell className="tabular text-right">{shipment._count.packages}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {shipment.manifest ? (
                      <Link href={`/outbound/manifests/${shipment.manifest.id}`} className="text-primary hover:underline">
                        {shipment.manifest.manifestNumber}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={shipment.status} />
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{formatDateTime(shipment.createdAt, locale)}</TableCell>
                  <TableCell className="text-right">
                    {shipment.awbNumber && shipment.status !== "CANCELLED" && (
                      <Button asChild variant="ghost" size="sm" className="min-h-9">
                        <Link href={`${BASE}/${shipment.id}/label`}>
                          <Printer aria-hidden />
                          {t("label")}
                        </Link>
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={CONFIG} />
      </Card>
    </div>
  );
}
