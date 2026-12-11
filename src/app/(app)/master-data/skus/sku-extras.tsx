import { Star, Trash2 } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUnitCost } from "@/lib/currency";
import { BARCODE_TYPES } from "@/lib/master-data/schemas";

import {
  addBarcodeAction,
  addSkuSupplierAction,
  removeBarcodeAction,
  removeSkuSupplierAction,
  saveSkuWarehouseSettingAction,
  setPreferredSupplierAction,
  setPrimaryBarcodeAction,
} from "./actions";

/** A one-button form posting {skuId,rowId} to a server action (remove / make primary…). */
function RowAction({ action, skuId, rowId, label, icon, destructive }: { action: (fd: FormData) => Promise<void>; skuId: string; rowId: string; label: string; icon: "star" | "trash"; destructive?: boolean }) {
  const Icon = icon === "star" ? Star : Trash2;
  return (
    <form action={action}>
      <input type="hidden" name="skuId" value={skuId} />
      <input type="hidden" name="rowId" value={rowId} />
      <Button type="submit" variant="ghost" size="sm" className={destructive ? "text-destructive hover:text-destructive" : undefined}>
        <Icon aria-hidden />
        <span className="sr-only sm:not-sr-only">{label}</span>
      </Button>
    </form>
  );
}

// ── barcodes ─────────────────────────────────────────────────────────────────

export async function BarcodesCard({
  skuId,
  barcodes,
  canManage,
}: {
  skuId: string;
  barcodes: { id: string; barcode: string; type: string; packQty: number; isPrimary: boolean }[];
  canManage: boolean;
}) {
  const [t, tc] = await Promise.all([getTranslations("skus"), getTranslations("common")]);

  return (
    <Card id="barcodes" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="text-base">{t("barcodes.title")}</CardTitle>
        <CardDescription>{t("barcodes.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {barcodes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("barcodes.none")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("barcodes.barcode")}</TableHead>
                <TableHead>{t("barcodes.type")}</TableHead>
                <TableHead className="text-right">{t("barcodes.packQty")}</TableHead>
                {canManage && <TableHead className="w-48" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {barcodes.map((b) => (
                <TableRow key={b.id}>
                  <TableCell className="font-mono">
                    {b.barcode}
                    {b.isPrimary && <span className="ml-2 rounded bg-accent px-1.5 py-0.5 font-sans text-[11px] font-medium text-accent-foreground">{t("barcodes.primary")}</span>}
                  </TableCell>
                  <TableCell>{b.type}</TableCell>
                  <TableCell className="tabular text-right">{b.packQty}</TableCell>
                  {canManage && (
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {!b.isPrimary && <RowAction action={setPrimaryBarcodeAction} skuId={skuId} rowId={b.id} label={t("barcodes.makePrimary")} icon="star" />}
                        <RowAction action={removeBarcodeAction} skuId={skuId} rowId={b.id} label={tc("remove")} icon="trash" destructive />
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {canManage && (
          <ActionForm action={addBarcodeAction} hidden={{ skuId }} submitLabel={t("barcodes.add")} className="space-y-4 border-t pt-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field name="barcode" label={t("barcodes.barcode")} required maxLength={60} inputMode="numeric" hint={t("barcodes.scanHint")} />
              <FieldSelect name="type" label={t("barcodes.type")} required defaultValue="EAN13" options={BARCODE_TYPES.map((v) => ({ value: v, label: v }))} />
              <Field name="packQty" type="number" inputMode="numeric" min={1} label={t("barcodes.packQty")} required defaultValue={1} hint={t("barcodes.packQtyHint")} />
            </div>
            <FieldCheckbox name="isPrimary" label={t("barcodes.primary")} hint={t("barcodes.primaryHint")} />
          </ActionForm>
        )}
      </CardContent>
    </Card>
  );
}

// ── suppliers ────────────────────────────────────────────────────────────────

export async function SuppliersCard({
  skuId,
  links,
  availableSuppliers,
  canManage,
}: {
  skuId: string;
  links: { id: string; supplierName: string; supplierCode: string; supplierSku: string | null; unitCost: { toString(): string }; minOrderQty: { toString(): string }; leadTimeDays: number | null; isPreferred: boolean }[];
  availableSuppliers: { id: string; code: string; name: string }[];
  canManage: boolean;
}) {
  const [t, tc] = await Promise.all([getTranslations("skus"), getTranslations("common")]);

  return (
    <Card id="suppliers" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="text-base">{t("suppliers.title")}</CardTitle>
        <CardDescription>{t("suppliers.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("suppliers.none")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.supplier")}</TableHead>
                <TableHead>{t("suppliers.supplierSku")}</TableHead>
                <TableHead className="text-right">{t("standardCost")}</TableHead>
                <TableHead className="text-right">{t("suppliers.moq")}</TableHead>
                <TableHead className="text-right">{t("suppliers.leadTime")}</TableHead>
                {canManage && <TableHead className="w-48" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {links.map((link) => (
                <TableRow key={link.id}>
                  <TableCell>
                    <span className="font-medium">{link.supplierName}</span>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">{link.supplierCode}</span>
                    {link.isPreferred && <span className="ml-2 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground">{t("suppliers.preferred")}</span>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{link.supplierSku ?? "—"}</TableCell>
                  <TableCell className="tabular text-right">{formatUnitCost(link.unitCost)}</TableCell>
                  <TableCell className="tabular text-right">{link.minOrderQty.toString()}</TableCell>
                  <TableCell className="tabular text-right">{link.leadTimeDays ?? "—"}</TableCell>
                  {canManage && (
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {!link.isPreferred && <RowAction action={setPreferredSupplierAction} skuId={skuId} rowId={link.id} label={t("suppliers.makePreferred")} icon="star" />}
                        <RowAction action={removeSkuSupplierAction} skuId={skuId} rowId={link.id} label={tc("remove")} icon="trash" destructive />
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {canManage && availableSuppliers.length > 0 && (
          <ActionForm action={addSkuSupplierAction} hidden={{ skuId }} submitLabel={t("suppliers.add")} className="space-y-4 border-t pt-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <FieldSelect name="supplierId" label={t("suppliers.supplier")} required options={availableSuppliers.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))} emptyLabel={t("suppliers.choose")} />
              <Field name="supplierSku" label={t("suppliers.supplierSku")} maxLength={60} />
              <Field name="unitCost" type="number" inputMode="decimal" step="0.0001" min={0} label={t("standardCost")} required defaultValue="0" />
              <Field name="minOrderQty" type="number" inputMode="decimal" step="any" min={0} label={t("suppliers.moq")} required defaultValue="1" />
              <Field name="leadTimeDays" type="number" inputMode="numeric" min={0} label={t("suppliers.leadTime")} hint={t("suppliers.leadTimeHint")} />
            </div>
            <FieldCheckbox name="isPreferred" label={t("suppliers.preferred")} hint={t("suppliers.preferredHint")} />
          </ActionForm>
        )}
      </CardContent>
    </Card>
  );
}

// ── per-warehouse planning ───────────────────────────────────────────────────

interface SettingRow {
  warehouse: { id: string; code: string; name: string };
  setting: { isStocked: boolean; reorderPoint: { toString(): string }; reorderQty: { toString(): string }; minStock: { toString(): string }; maxStock: { toString(): string } | null; safetyStock: { toString(): string }; defaultPickBinId: string | null } | null;
  pickBins: { id: string; code: string }[];
}

export async function WarehouseSettingsCard({ skuId, rows, canManage }: { skuId: string; rows: SettingRow[]; canManage: boolean }) {
  const t = await getTranslations("skus");

  return (
    <Card id="warehouses" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="text-base">{t("planning.title")}</CardTitle>
        <CardDescription>{t("planning.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.length === 0 && <p className="text-sm text-muted-foreground">{t("planning.none")}</p>}
        {rows.map(({ warehouse, setting, pickBins }) => (
          <details key={warehouse.id} open={rows.length === 1 || !!setting} className="group rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-medium select-none">
              <span className="font-mono text-sm">{warehouse.code}</span>
              <span>{warehouse.name}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {setting ? t("planning.reorderSummary", { point: setting.reorderPoint.toString(), qty: setting.reorderQty.toString() }) : t("planning.notConfigured")}
              </span>
            </summary>
            <div className="border-t p-4">
              <ActionForm action={saveSkuWarehouseSettingAction} hidden={{ skuId, warehouseId: warehouse.id }} submitLabel={t("planning.save")} readOnly={!canManage}>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Field name="reorderPoint" type="number" inputMode="decimal" step="any" min={0} label={t("planning.reorderPoint")} required defaultValue={setting?.reorderPoint.toString() ?? "0"} hint={t("planning.reorderPointHint")} />
                  <Field name="reorderQty" type="number" inputMode="decimal" step="any" min={0} label={t("planning.reorderQty")} required defaultValue={setting?.reorderQty.toString() ?? "0"} hint={t("planning.reorderQtyHint")} />
                  <Field name="safetyStock" type="number" inputMode="decimal" step="any" min={0} label={t("planning.safetyStock")} required defaultValue={setting?.safetyStock.toString() ?? "0"} hint={t("planning.safetyStockHint")} />
                  <Field name="minStock" type="number" inputMode="decimal" step="any" min={0} label={t("planning.minStock")} required defaultValue={setting?.minStock.toString() ?? "0"} />
                  <Field name="maxStock" type="number" inputMode="decimal" step="any" min={0} label={t("planning.maxStock")} defaultValue={setting?.maxStock?.toString()} />
                  <FieldSelect
                    name="defaultPickBinId"
                    label={t("planning.pickFace")}
                    defaultValue={setting?.defaultPickBinId}
                    emptyLabel={t("planning.noPickFace")}
                    options={pickBins.map((b) => ({ value: b.id, label: b.code }))}
                    hint={t("planning.pickFaceHint")}
                  />
                </div>
                <FieldCheckbox name="isStocked" label={t("planning.stocked")} hint={t("planning.stockedHint")} defaultChecked={setting?.isStocked ?? true} />
              </ActionForm>
            </div>
          </details>
        ))}
      </CardContent>
    </Card>
  );
}
