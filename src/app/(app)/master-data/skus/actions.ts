"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { audit, pick, selectedIds, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { DomainError, type Actor } from "@/lib/domain";
import { copySkuToUnit, linkSkuToUnit, unlinkSku } from "@/lib/master-data/sku-units";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { brandIdFor } from "@/lib/master-data/brands";
import {
  skuBarcodeSchema,
  skuSchema,
  skuSupplierSchema,
  skuWarehouseSettingSchema,
  TEMPERATURES,
} from "@/lib/master-data/schemas";
import { assertPermission, assertWarehouseAccess } from "@/lib/rbac/guards";
import { getUnitScope, resolveTargetUnit, visibleUnitIds } from "@/lib/unit-context";
import { code as codeField, isUuid, oneOf, text } from "@/lib/validation";

const LIST = "/master-data/skus";
const AUDITED = [
  "code", "name", "categoryId", "brand", "baseUom", "unitsPerCase", "trackingType", "hasExpiry", "shelfLifeDays",
  "minRemainingShelfLifeDays", "allocationStrategy", "costingMethod", "standardCost", "listPrice", "weightKg",
  "lengthCm", "widthCm", "heightCm", "temperatureClass", "sizeClass", "isHazmat", "status", "externalId",
] as const;

const barcodeField = (fields: string[] | null) => (fields?.some((f) => f.includes("barcode")) ? "barcode" : "code");

/** A category a SKU of this unit may use: a group-wide one or one of the same unit. */
const categoryOfUnit = (id: string, businessUnitId: string, activeOnly: boolean) =>
  getDb().skuCategory.findFirst({
    where: { id, ...(activeOnly ? { isActive: true } : {}), OR: [{ businessUnitId: null }, { businessUnitId }] },
    select: { id: true },
  });

// ── SKU ──────────────────────────────────────────────────────────────────────

export async function createSkuAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(skuSchema, values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  let businessUnitId: string;
  try {
    businessUnitId = await resolveTargetUnit(values.businessUnitId || null);
  } catch (error) {
    if (error instanceof DomainError) return formError(values, error.code, { businessUnitId: "invalidValue" });
    throw error;
  }
  const category = await categoryOfUnit(parsed.data.categoryId, businessUnitId, true);
  if (!category) return formError(values, "invalidCategory", { categoryId: "invalidValue" });

  // Optional first barcode, entered on the create form. Same rules as adding a barcode later: a code longer
  // than the scanner lookup accepts could never be scanned.
  const firstBarcode = (values.barcode ?? "").trim();
  if (firstBarcode && !skuBarcodeSchema.shape.barcode.safeParse(firstBarcode).success) {
    return { status: "error", fieldErrors: { barcode: "maxLength:60" }, values };
  }

  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      const brandId = await brandIdFor(tx, businessUnitId, parsed.data.brand);
      const sku = await tx.sku.create({ data: { ...parsed.data, businessUnitId, brandId } });
      // Every SKU owns one default batch: untracked stock sits in it, which keeps the
      // balance key (bin, sku, batch, status) free of NULLs.
      await tx.batch.create({ data: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true, notes: "System batch for untracked stock" } });
      if (firstBarcode) {
        await tx.skuBarcode.create({ data: { skuId: sku.id, barcode: firstBarcode, type: "EAN13", packQty: 1, isPrimary: true } });
      }
      await audit(tx, session, { action: "sku.create", entityType: "Sku", entityId: sku.id, after: snapshot(pick(sku, AUDITED)) });
      return sku.id;
    });
  } catch (error) {
    const fields = uniqueViolation(error);
    if (fields) return formError(values, "duplicateCode", { [barcodeField(fields)]: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateSkuAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const db = getDb();
  const existing = isUuid(values.id)
    ? await db.sku.findFirst({ where: { id: values.id, businessUnitId: { in: await visibleUnitIds() } } })
    : null;
  if (!existing) return formError(values, "notFound");

  const parsed = parseForm(skuSchema, values);
  if (!parsed.ok) return parsed.state;

  const category = await categoryOfUnit(parsed.data.categoryId, existing.businessUnitId, false);
  if (!category) return formError(values, "invalidCategory", { categoryId: "invalidValue" });

  // Changing HOW a SKU is tracked after stock exists would make history unreadable.
  const trackingChanged = parsed.data.trackingType !== existing.trackingType || parsed.data.hasExpiry !== existing.hasExpiry;
  if (trackingChanged && (await db.stockLedger.count({ where: { skuId: existing.id }, take: 1 })) > 0) {
    return formError(values, "skuTrackingLocked", { trackingType: "invalidValue" });
  }
  // The same goes for the costing method: switching to FIFO once stock exists leaves no cost layers to consume.
  if (parsed.data.costingMethod !== existing.costingMethod && (await db.stockLedger.count({ where: { skuId: existing.id }, take: 1 })) > 0) {
    return formError(values, "skuCostingLocked", { costingMethod: "invalidValue" });
  }

  const { code: _locked, ...data } = parsed.data;
  await db.$transaction(async (tx) => {
    const brandId = await brandIdFor(tx, existing.businessUnitId, data.brand);
    const updated = await tx.sku.update({ where: { id: existing.id }, data: { ...data, brandId } });
    await audit(tx, session, {
      action: "sku.update",
      entityType: "Sku",
      entityId: existing.id,
      before: snapshot(pick(existing, AUDITED)),
      after: snapshot(pick(updated, AUDITED)),
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}/${existing.id}?notice=updated`);
}

async function setStatus(formData: FormData, status: "ACTIVE" | "INACTIVE"): Promise<never> {
  const session = await assertPermission("masterdata.manage");
  const db = getDb();
  const units = await visibleUnitIds();
  let updated = 0;

  await db.$transaction(async (tx) => {
    for (const id of selectedIds(formData)) {
      const sku = await tx.sku.findFirst({ where: { id, businessUnitId: { in: units } }, select: { status: true } });
      if (!sku || sku.status === status) continue;
      await tx.sku.update({ where: { id }, data: { status } });
      await audit(tx, session, { action: status === "ACTIVE" ? "sku.activate" : "sku.deactivate", entityType: "Sku", entityId: id, before: { status: sku.status }, after: { status } });
      updated++;
    }
  });

  revalidatePath(LIST);
  redirect(`${LIST}?notice=bulkUpdated&n=${updated}&skipped=0`);
}

export async function activateSkusAction(formData: FormData): Promise<void> {
  await setStatus(formData, "ACTIVE");
}

export async function deactivateSkusAction(formData: FormData): Promise<void> {
  await setStatus(formData, "INACTIVE");
}

// ── barcodes ─────────────────────────────────────────────────────────────────

/** The SKU named by the form, if it belongs to a unit the user may see. */
async function skuOr404(values: Record<string, string>) {
  return isUuid(values.skuId) ? visibleSku(values.skuId) : null;
}

async function visibleSku(id: string) {
  return getDb().sku.findFirst({ where: { id, businessUnitId: { in: await visibleUnitIds() } }, select: { id: true, businessUnitId: true } });
}

export async function addBarcodeAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const sku = await skuOr404(values);
  if (!sku) return formError(values, "notFound");
  const parsed = parseForm(skuBarcodeSchema, values);
  if (!parsed.ok) return parsed.state;

  try {
    await getDb().$transaction(async (tx) => {
      // At most one primary barcode per SKU (also enforced by a partial unique index).
      if (parsed.data.isPrimary) await tx.skuBarcode.updateMany({ where: { skuId: sku.id, isPrimary: true }, data: { isPrimary: false } });
      const created = await tx.skuBarcode.create({ data: { skuId: sku.id, ...parsed.data } });
      await audit(tx, session, { action: "sku.barcode.add", entityType: "Sku", entityId: sku.id, after: snapshot(pick(created, ["barcode", "type", "packQty", "isPrimary"] as const)) });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateBarcode", { barcode: "duplicate" });
    throw error;
  }

  revalidatePath(`${LIST}/${sku.id}`);
  redirect(`${LIST}/${sku.id}?notice=barcodeAdded#barcodes`);
}

const rowSchema = z.object({ skuId: z.uuid(), rowId: z.uuid() });

export async function removeBarcodeAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const parsed = rowSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  if (!(await visibleSku(parsed.data.skuId))) redirect(LIST);

  await getDb().$transaction(async (tx) => {
    const removed = await tx.skuBarcode.findFirst({ where: { id: parsed.data.rowId, skuId: parsed.data.skuId } });
    if (!removed) return;
    await tx.skuBarcode.delete({ where: { id: removed.id } });
    await audit(tx, session, { action: "sku.barcode.remove", entityType: "Sku", entityId: parsed.data.skuId, before: { barcode: removed.barcode } });
  });

  revalidatePath(`${LIST}/${parsed.data.skuId}`);
  redirect(`${LIST}/${parsed.data.skuId}?notice=barcodeRemoved#barcodes`);
}

export async function setPrimaryBarcodeAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const parsed = rowSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  if (!(await visibleSku(parsed.data.skuId))) redirect(LIST);

  await getDb().$transaction(async (tx) => {
    const target = await tx.skuBarcode.findFirst({ where: { id: parsed.data.rowId, skuId: parsed.data.skuId } });
    if (!target) return;
    await tx.skuBarcode.updateMany({ where: { skuId: parsed.data.skuId, isPrimary: true }, data: { isPrimary: false } });
    await tx.skuBarcode.update({ where: { id: target.id }, data: { isPrimary: true } });
    await audit(tx, session, { action: "sku.barcode.primary", entityType: "Sku", entityId: parsed.data.skuId, after: { barcode: target.barcode } });
  });

  revalidatePath(`${LIST}/${parsed.data.skuId}`);
  redirect(`${LIST}/${parsed.data.skuId}?notice=updated#barcodes`);
}

// ── suppliers ────────────────────────────────────────────────────────────────

export async function addSkuSupplierAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const sku = await skuOr404(values);
  if (!sku) return formError(values, "notFound");
  const parsed = parseForm(skuSupplierSchema, values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  // A SKU is bought only from suppliers of its own unit.
  const supplier = await db.supplier.findFirst({ where: { id: parsed.data.supplierId, isActive: true, businessUnitId: sku.businessUnitId }, select: { id: true } });
  if (!supplier) return formError(values, "invalidSupplier", { supplierId: "invalidValue" });

  try {
    await db.$transaction(async (tx) => {
      if (parsed.data.isPreferred) await tx.skuSupplier.updateMany({ where: { skuId: sku.id, isPreferred: true }, data: { isPreferred: false } });
      const created = await tx.skuSupplier.create({ data: { skuId: sku.id, ...parsed.data } });
      await audit(tx, session, { action: "sku.supplier.add", entityType: "Sku", entityId: sku.id, after: snapshot(pick(created, ["supplierId", "supplierSku", "unitCost", "minOrderQty", "leadTimeDays", "isPreferred"] as const)) });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateSupplierLink", { supplierId: "duplicate" });
    throw error;
  }

  revalidatePath(`${LIST}/${sku.id}`);
  redirect(`${LIST}/${sku.id}?notice=supplierLinked#suppliers`);
}

export async function removeSkuSupplierAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const parsed = rowSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  if (!(await visibleSku(parsed.data.skuId))) redirect(LIST);

  await getDb().$transaction(async (tx) => {
    const link = await tx.skuSupplier.findFirst({ where: { id: parsed.data.rowId, skuId: parsed.data.skuId } });
    if (!link) return;
    await tx.skuSupplier.delete({ where: { id: link.id } });
    await audit(tx, session, { action: "sku.supplier.remove", entityType: "Sku", entityId: parsed.data.skuId, before: { supplierId: link.supplierId } });
  });

  revalidatePath(`${LIST}/${parsed.data.skuId}`);
  redirect(`${LIST}/${parsed.data.skuId}?notice=supplierUnlinked#suppliers`);
}

export async function setPreferredSupplierAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const parsed = rowSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  if (!(await visibleSku(parsed.data.skuId))) redirect(LIST);

  await getDb().$transaction(async (tx) => {
    const link = await tx.skuSupplier.findFirst({ where: { id: parsed.data.rowId, skuId: parsed.data.skuId } });
    if (!link) return;
    await tx.skuSupplier.updateMany({ where: { skuId: parsed.data.skuId, isPreferred: true }, data: { isPreferred: false } });
    await tx.skuSupplier.update({ where: { id: link.id }, data: { isPreferred: true } });
    await audit(tx, session, { action: "sku.supplier.preferred", entityType: "Sku", entityId: parsed.data.skuId, after: { supplierId: link.supplierId } });
  });

  revalidatePath(`${LIST}/${parsed.data.skuId}`);
  redirect(`${LIST}/${parsed.data.skuId}?notice=updated#suppliers`);
}

// ── per-warehouse planning settings ──────────────────────────────────────────

export async function saveSkuWarehouseSettingAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const sku = await skuOr404(values);
  if (!sku) return formError(values, "notFound");

  const parsed = parseForm(skuWarehouseSettingSchema, values);
  if (!parsed.ok) return parsed.state;
  const session = await assertWarehouseAccess(parsed.data.warehouseId);

  const db = getDb();
  // A SKU is stocked only in warehouses of its own unit.
  if (!(await db.warehouse.findFirst({ where: { id: parsed.data.warehouseId, businessUnitId: sku.businessUnitId }, select: { id: true } }))) {
    return formError(values, "businessUnitMismatch", { warehouseId: "invalidValue" });
  }
  // The pick face must be a real bin of THAT warehouse, never an id from the client taken on trust.
  if (parsed.data.defaultPickBinId) {
    const bin = await db.bin.findFirst({ where: { id: parsed.data.defaultPickBinId, warehouseId: parsed.data.warehouseId }, select: { id: true } });
    if (!bin) return formError(values, "invalidBin", { defaultPickBinId: "invalidValue" });
  }

  const { warehouseId, ...data } = parsed.data;
  await db.$transaction(async (tx) => {
    const before = await tx.skuWarehouseSetting.findUnique({ where: { skuId_warehouseId: { skuId: sku.id, warehouseId } } });
    const saved = await tx.skuWarehouseSetting.upsert({
      where: { skuId_warehouseId: { skuId: sku.id, warehouseId } },
      create: { skuId: sku.id, warehouseId, ...data },
      update: data,
    });
    const keys = ["isStocked", "reorderPoint", "reorderQty", "minStock", "maxStock", "safetyStock", "defaultPickBinId"] as const;
    await audit(tx, session, {
      action: "sku.settings.save",
      entityType: "Sku",
      entityId: sku.id,
      warehouseId,
      before: before ? snapshot(pick(before, keys)) : undefined,
      after: snapshot(pick(saved, keys)),
    });
  });

  revalidatePath(`${LIST}/${sku.id}`);
  redirect(`${LIST}/${sku.id}?notice=updated#warehouses`);
}

// ── categories ───────────────────────────────────────────────────────────────

const categorySchema = z.object({
  code: codeField(20),
  name: text(80),
  defaultTemperatureClass: oneOf(TEMPERATURES),
});

export async function createCategoryAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(categorySchema, values);
  if (!parsed.ok) return parsed.state;

  // A category belongs to the selected unit. In group mode it is shared by the whole group, which only a user who
  // sees every unit may create.
  const scope = await getUnitScope();
  const businessUnitId = scope.current?.id ?? null;
  if (!businessUnitId && !session.user.allBusinessUnits) return formError(values, "businessUnitRequired");

  try {
    await getDb().$transaction(async (tx) => {
      const created = await tx.skuCategory.create({ data: { ...parsed.data, businessUnitId } });
      await audit(tx, session, { action: "category.create", entityType: "SkuCategory", entityId: created.id, after: snapshot(created) });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { code: "duplicate" });
    throw error;
  }

  revalidatePath(`${LIST}/categories`);
  redirect(`${LIST}/categories?notice=created`);
}

export async function toggleCategoryAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const id = formValues(formData).id;
  if (!isUuid(id)) redirect(`${LIST}/categories`);
  const units = await visibleUnitIds();

  await getDb().$transaction(async (tx) => {
    const category = await tx.skuCategory.findUnique({ where: { id } });
    if (!category) return;
    // A group-wide category is switched off for every unit, so only a user who sees every unit may do it.
    if (category.businessUnitId === null ? !session.user.allBusinessUnits : !units.includes(category.businessUnitId)) return;
    await tx.skuCategory.update({ where: { id }, data: { isActive: !category.isActive } });
    await audit(tx, session, { action: category.isActive ? "category.deactivate" : "category.activate", entityType: "SkuCategory", entityId: id, before: { isActive: category.isActive }, after: { isActive: !category.isActive } });
  });

  revalidatePath(`${LIST}/categories`);
  redirect(`${LIST}/categories?notice=updated`);
}

// ── the same SKU in other business units ─────────────────────────────────────

async function unitLinkTransition(formData: FormData, run: (actor: Actor, skuId: string, unitId: string) => Promise<string | void>, notice: string): Promise<never> {
  const actor = await currentActor("masterdata.manage");
  const skuId = String(formData.get("skuId") ?? "");
  const unitId = String(formData.get("unitId") ?? "");
  if (!isUuid(skuId) || !isUuid(unitId)) redirect(LIST);
  let target = skuId;
  try {
    target = (await run(actor, skuId, unitId)) || skuId;
  } catch (error) {
    redirect(`${LIST}/${skuId}?${errorQuery(domainErrorCode(error))}#units`);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${target}?notice=${notice}#units`);
}

export async function copySkuToUnitAction(formData: FormData): Promise<void> {
  // Stays on the original: the copy is one click away in the card.
  await unitLinkTransition(formData, async (actor, skuId, unitId) => void (await copySkuToUnit(actor, skuId, unitId)), "skuCopied");
}

export async function linkSkuToUnitAction(formData: FormData): Promise<void> {
  const code = String(formData.get("code") ?? "").slice(0, 40);
  await unitLinkTransition(formData, (actor, skuId, unitId) => linkSkuToUnit(actor, skuId, code, unitId), "skuLinked");
}

export async function unlinkSkuAction(formData: FormData): Promise<void> {
  await unitLinkTransition(formData, (actor, skuId, unitId) => unlinkSku(actor, skuId, unitId), "skuUnlinked");
}
