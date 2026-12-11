import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { skuAcrossUnits } from "@/lib/master-data/sku-units";
import { isUuid } from "@/lib/validation";
import { requireVisibleUnit, visibleUnitIds } from "@/lib/unit-context";
import { getUserWarehousesOfUnit } from "@/lib/warehouse-context";

import { updateSkuAction } from "../actions";
import { SkuForm } from "../sku-form";
import { BarcodesCard, SuppliersCard, WarehouseSettingsCard } from "../sku-extras";
import { UnitLinksCard } from "../unit-links-card";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("skus"))("detailTitle") };
}

export default async function SkuPage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("skus"), getLocale()]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const sku = await db.sku.findUnique({
    where: { id },
    include: {
      businessUnit: { select: { code: true, name: true } },
      barcodes: { orderBy: [{ isPrimary: "desc" }, { barcode: "asc" }] },
      suppliers: { include: { supplier: { select: { id: true, code: true, name: true } } }, orderBy: [{ isPreferred: "desc" }, { supplier: { name: "asc" } }] },
    },
  });
  if (!sku) notFound();
  await requireVisibleUnit(sku.businessUnitId);

  const canManage = can(session.user.role, "masterdata.manage");
  // A SKU lives in its own unit: its warehouses, categories and suppliers are those of that unit.
  const warehouses = await getUserWarehousesOfUnit(sku.businessUnitId);
  const linkedIds = sku.suppliers.map((s) => s.supplierId);
  const warehouseIds = warehouses.map((w) => w.id);
  const ofUnit = { OR: [{ businessUnitId: null }, { businessUnitId: sku.businessUnitId }] };

  const [categories, availableSuppliers, settings, stock, otherUnits] = await Promise.all([
    db.skuCategory.findMany({ where: { AND: [ofUnit, { OR: [{ isActive: true }, { id: sku.categoryId }] }] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    db.supplier.findMany({ where: { isActive: true, businessUnitId: sku.businessUnitId, id: { notIn: linkedIds } }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } }),
    db.skuWarehouseSetting.findMany({ where: { skuId: id, warehouseId: { in: warehouseIds } } }),
    db.stockBalance.groupBy({ by: ["warehouseId", "status"], where: { skuId: id, warehouseId: { in: warehouseIds } }, _sum: { qtyOnHand: true } }),
    visibleUnitIds().then((ids) => skuAcrossUnits(id, ids)),
  ]);

  // Pick-face choices: every active pick-face bin, plus whichever bin is already chosen
  // (so an existing setting never silently disappears from the dropdown).
  const chosenBinIds = settings.flatMap((s) => (s.defaultPickBinId ? [s.defaultPickBinId] : []));
  const pickBins = await db.bin.findMany({
    where: {
      warehouseId: { in: warehouseIds },
      OR: [{ isPickFace: true, status: "ACTIVE" }, { id: { in: chosenBinIds } }],
    },
    orderBy: { code: "asc" },
    select: { id: true, code: true, warehouseId: true },
  });

  const rows = warehouses.map((warehouse) => ({
    warehouse,
    setting: settings.find((s) => s.warehouseId === warehouse.id) ?? null,
    pickBins: pickBins.filter((b) => b.warehouseId === warehouse.id),
  }));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={sku.name}
        description={<span className="font-mono">{sku.code}</span>}
        back={{ href: "/master-data/skus", label: t("title") }}
        actions={<StatusBadge status={sku.status} />}
      />
      <Notice searchParams={raw} />

      {stock.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("stockSummary")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {stock.map((row) => {
                const warehouse = warehouses.find((w) => w.id === row.warehouseId);
                return (
                  <li key={`${row.warehouseId}-${row.status}`} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                    <span className="min-w-0">
                      <span className="block font-mono text-xs text-muted-foreground">{warehouse?.code}</span>
                      <StatusBadge status={row.status} />
                    </span>
                    <span className="tabular text-lg font-semibold">{formatQuantity(row._sum.qtyOnHand?.toString() ?? 0, locale)}</span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <SkuForm action={updateSkuAction} categories={categories} sku={sku} unit={sku.businessUnit} readOnly={!canManage} />

      <BarcodesCard skuId={sku.id} barcodes={sku.barcodes} canManage={canManage} />
      <SuppliersCard
        skuId={sku.id}
        canManage={canManage}
        availableSuppliers={availableSuppliers}
        links={sku.suppliers.map((s) => ({
          id: s.id, supplierName: s.supplier.name, supplierCode: s.supplier.code, supplierSku: s.supplierSku,
          unitCost: s.unitCost, minOrderQty: s.minOrderQty, leadTimeDays: s.leadTimeDays, isPreferred: s.isPreferred,
        }))}
      />
      <WarehouseSettingsCard skuId={sku.id} rows={rows} canManage={canManage} />
      <UnitLinksCard skuId={sku.id} rows={otherUnits} canManage={canManage} />
    </div>
  );
}
