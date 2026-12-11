import { UserMinus, UserPlus } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { z } from "zod";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { requireVisibleUnit } from "@/lib/unit-context";

import { assignUserAction, unassignUserAction, updateWarehouseAction } from "../actions";
import { WarehouseForm } from "../warehouse-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const OPEN_PO = ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED"] as const;
const OPEN_ORDER = ["PENDING", "ALLOCATED", "PARTIALLY_ALLOCATED", "BACKORDER", "PICKING", "PICKED", "PACKING", "PACKED"] as const;

async function load(idParam: string) {
  if (!z.uuid().safeParse(idParam).success) notFound();
  const db = getDb();
  const warehouse = await db.warehouse.findUnique({
    where: { id: idParam },
    include: {
      businessUnit: { select: { code: true, name: true } },
      userAccess: { include: { user: { select: { id: true, name: true, email: true, role: true, isActive: true } } }, orderBy: { user: { name: "asc" } } },
      _count: { select: { zones: true, bins: true } },
    },
  });
  if (!warehouse) notFound();
  await requireVisibleUnit(warehouse.businessUnitId);
  return warehouse;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await load((await params).id)).name };
}

export default async function WarehousePage({ params, searchParams }: Props) {
  await requirePermission("warehouses.manage");
  const [{ id }, raw, t, tRoles, locale] = await Promise.all([params, searchParams, getTranslations("warehouses"), getTranslations("roles"), getLocale()]);
  const warehouse = await load(id);
  const db = getDb();

  const [stock, openPos, openOrders, assignable] = await Promise.all([
    db.stockBalance.aggregate({ where: { warehouseId: id }, _sum: { qtyOnHand: true } }),
    db.purchaseOrder.count({ where: { warehouseId: id, status: { in: [...OPEN_PO] } } }),
    db.salesOrder.count({ where: { warehouseId: id, status: { in: [...OPEN_ORDER] } } }),
    // Users who need an explicit assignment: active, and not already allowed everywhere or assigned here.
    db.user.findMany({
      where: { isActive: true, allWarehouses: false, warehouseAccess: { none: { warehouseId: id } } },
      select: { id: true, name: true, email: true, role: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const stats = [
    { label: t("stats.zones"), value: formatQuantity(warehouse._count.zones, locale) },
    { label: t("stats.bins"), value: formatQuantity(warehouse._count.bins, locale) },
    { label: t("stats.units"), value: formatQuantity(stock._sum.qtyOnHand?.toNumber() ?? 0, locale) },
    { label: t("stats.openPos"), value: formatQuantity(openPos, locale) },
    { label: t("stats.openOrders"), value: formatQuantity(openOrders, locale) },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={warehouse.name}
        description={<span className="font-mono">{warehouse.code}</span>}
        back={{ href: "/master-data/warehouses", label: t("title") }}
        actions={<StatusBadge status={warehouse.isActive ? "ACTIVE" : "INACTIVE"} />}
      />
      <Notice searchParams={raw} />

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-xl border bg-card px-4 py-3">
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="tabular mt-1 text-xl font-semibold">{stat.value}</dd>
          </div>
        ))}
      </dl>

      <WarehouseForm action={updateWarehouseAction} warehouse={warehouse} unit={warehouse.businessUnit} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("staff.title")}</CardTitle>
          <CardDescription>{t("staff.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {warehouse.userAccess.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("staff.none")}</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {warehouse.userAccess.map(({ user }) => (
                <li key={user.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                  </div>
                  <span className="rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">{tRoles(user.role)}</span>
                  {!user.isActive && <StatusBadge status="INACTIVE" />}
                  <form action={unassignUserAction}>
                    <input type="hidden" name="warehouseId" value={warehouse.id} />
                    <input type="hidden" name="userId" value={user.id} />
                    <Button type="submit" variant="ghost" size="sm" className="text-destructive hover:text-destructive">
                      <UserMinus aria-hidden />
                      {t("staff.remove")}
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          )}

          {assignable.length > 0 && (
            <form action={assignUserAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="warehouseId" value={warehouse.id} />
              <div className="min-w-60 flex-1">
                <label htmlFor="assign-user" className="mb-1.5 block text-sm font-medium">
                  {t("staff.add")}
                </label>
                <NativeSelect id="assign-user" name="userId" required defaultValue="">
                  <option value="" disabled>
                    {t("staff.choose")}
                  </option>
                  {assignable.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name} — {tRoles(user.role)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <Button type="submit">
                <UserPlus aria-hidden />
                {t("staff.assign")}
              </Button>
            </form>
          )}
          <p className="text-xs text-muted-foreground">{t("staff.allAccessNote")}</p>
        </CardContent>
      </Card>
    </div>
  );
}
