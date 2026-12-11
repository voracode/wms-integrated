"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { audit, pick, selectedIds, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { generateBins } from "@/lib/master-data/bin-generator";
import { binGeneratorSchema, binSchema, zoneSchema } from "@/lib/master-data/schemas";
import { defaultBinBarcode } from "@/lib/master-data/warehouse-layout";
import { assertPermission, assertWarehouseAccess, ForbiddenError, hasWarehouseAccess } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

const LIST = "/master-data/bins";
const BIN_AUDITED = ["code", "barcode", "zoneId", "aisle", "rack", "level", "position", "pickSequence", "sizeClass", "maxWeightKg", "maxVolumeM3", "maxUnits", "isPickFace", "allowMixedSku", "status"] as const;
const ZONE_AUDITED = ["code", "name", "type", "temperatureClass", "isActive"] as const;

/** The warehouse comes from the form, but it is only trusted after an access check. */
async function authorisedWarehouse(values: Record<string, string>) {
  const warehouseId = values.warehouseId ?? "";
  if (!isUuid(warehouseId)) throw new ForbiddenError("invalid warehouse");
  const session = await assertWarehouseAccess(warehouseId);
  const warehouse = await getDb().warehouse.findFirst({ where: { id: warehouseId, isActive: true }, select: { id: true, code: true } });
  return { session, warehouse };
}

// ── bins ─────────────────────────────────────────────────────────────────────

export async function createBinAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const { session, warehouse } = await authorisedWarehouse(values);
  if (!warehouse) return formError(values, "warehouseRequired");

  const parsed = parseForm(binSchema, values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  const zone = await db.zone.findFirst({ where: { id: parsed.data.zoneId, warehouseId: warehouse.id }, select: { id: true } });
  if (!zone) return formError(values, "invalidZone", { zoneId: "invalidValue" });

  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      const created = await tx.bin.create({
        data: { ...parsed.data, warehouseId: warehouse.id, barcode: parsed.data.barcode ?? defaultBinBarcode(warehouse.code, parsed.data.code) },
      });
      await audit(tx, session, { action: "bin.create", entityType: "Bin", entityId: created.id, warehouseId: warehouse.id, after: snapshot(pick(created, BIN_AUDITED)) });
      return created.id;
    });
  } catch (error) {
    const fields = uniqueViolation(error);
    if (fields) return formError(values, "duplicateCode", { [fields.some((f) => f.includes("barcode")) ? "barcode" : "code"]: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateBinAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const db = getDb();
  const existing = isUuid(values.id) ? await db.bin.findUnique({ where: { id: values.id } }) : null;
  if (!existing) return formError(values, "notFound");
  const session = await assertWarehouseAccess(existing.warehouseId);

  const parsed = parseForm(binSchema, values);
  if (!parsed.ok) return parsed.state;

  const zone = await db.zone.findFirst({ where: { id: parsed.data.zoneId, warehouseId: existing.warehouseId }, select: { id: true } });
  if (!zone) return formError(values, "invalidZone", { zoneId: "invalidValue" });

  // Locations are referenced by the ledger forever, so the code is fixed once created.
  const { code: _locked, ...data } = parsed.data;
  try {
    await db.$transaction(async (tx) => {
      const updated = await tx.bin.update({ where: { id: existing.id }, data: { ...data, barcode: data.barcode ?? existing.barcode } });
      await audit(tx, session, {
        action: "bin.update",
        entityType: "Bin",
        entityId: existing.id,
        warehouseId: existing.warehouseId,
        before: snapshot(pick(existing, BIN_AUDITED)),
        after: snapshot(pick(updated, BIN_AUDITED)),
      });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { barcode: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${existing.id}?notice=updated`);
}

async function setBinStatus(formData: FormData, status: "ACTIVE" | "BLOCKED"): Promise<never> {
  const session = await assertPermission("masterdata.manage");
  const db = getDb();
  // Blocking applies to usable bins; unblocking ONLY to blocked ones (a bin under maintenance is released by
  // whoever is doing the maintenance, not by a bulk "unblock").
  const changeable = status === "BLOCKED" ? ["ACTIVE", "MAINTENANCE"] : ["BLOCKED"];
  let updated = 0;
  let skipped = 0;

  // One transaction, and bins from a warehouse the user cannot access are skipped instead of throwing half-way
  // through: either the whole selection is applied or none of it.
  await db.$transaction(async (tx) => {
    for (const id of selectedIds(formData)) {
      const bin = await tx.bin.findUnique({ where: { id }, select: { warehouseId: true, status: true } });
      if (!bin || !hasWarehouseAccess(session.user, bin.warehouseId) || !changeable.includes(bin.status)) {
        skipped++;
        continue;
      }
      await tx.bin.update({ where: { id }, data: { status } });
      await audit(tx, session, {
        action: status === "BLOCKED" ? "bin.block" : "bin.unblock",
        entityType: "Bin",
        entityId: id,
        warehouseId: bin.warehouseId,
        before: { status: bin.status },
        after: { status },
      });
      updated++;
    }
  });

  revalidatePath(LIST);
  redirect(`${LIST}?notice=bulkUpdated&n=${updated}&skipped=${skipped}`);
}

export async function blockBinsAction(formData: FormData): Promise<void> {
  await setBinStatus(formData, "BLOCKED");
}

export async function unblockBinsAction(formData: FormData): Promise<void> {
  await setBinStatus(formData, "ACTIVE");
}

// ── generator ────────────────────────────────────────────────────────────────

export async function generateBinsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const { session, warehouse } = await authorisedWarehouse(values);
  if (!warehouse) return formError(values, "warehouseRequired");

  const parsed = parseForm(binGeneratorSchema, values);
  if (!parsed.ok) return parsed.state;
  const { zoneId, sizeClass, ...rest } = parsed.data;

  const db = getDb();
  const zone = await db.zone.findFirst({ where: { id: zoneId, warehouseId: warehouse.id }, select: { id: true } });
  if (!zone) return formError(values, "invalidZone", { zoneId: "invalidValue" });

  const planned = generateBins({ warehouseCode: warehouse.code, ...rest });
  // A bin is skipped when its code OR its barcode is already taken in this warehouse (both are unique).
  const taken = await db.bin.findMany({
    where: { warehouseId: warehouse.id, OR: [{ code: { in: planned.map((b) => b.code) } }, { barcode: { in: planned.map((b) => b.barcode) } }] },
    select: { code: true, barcode: true },
  });
  const takenCodes = new Set(taken.map((b) => b.code));
  const takenBarcodes = new Set(taken.flatMap((b) => (b.barcode ? [b.barcode] : [])));
  const fresh = planned.filter((bin) => !takenCodes.has(bin.code) && !takenBarcodes.has(bin.barcode));
  let created = 0;

  await db.$transaction(async (tx) => {
    if (fresh.length > 0) {
      // skipDuplicates is the backstop for a bin someone else created while this one was being planned.
      const result = await tx.bin.createMany({
        skipDuplicates: true,
        data: fresh.map((bin) => ({
          warehouseId: warehouse.id,
          zoneId,
          code: bin.code,
          barcode: bin.barcode,
          aisle: bin.aisle,
          rack: bin.rack,
          level: bin.level,
          position: "1",
          pickSequence: bin.pickSequence,
          sizeClass,
          isPickFace: bin.pickFace,
        })),
      });
      created = result.count;
    }
    await audit(tx, session, {
      action: "bin.generate",
      entityType: "Bin",
      entityId: null,
      warehouseId: warehouse.id,
      after: { zoneId, aisle: rest.aisle, created, skipped: planned.length - created, first: fresh[0]?.code ?? null, last: fresh.at(-1)?.code ?? null },
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}?notice=binsGenerated&n=${created}&skipped=${planned.length - created}`);
}

// ── zones ────────────────────────────────────────────────────────────────────

export async function createZoneAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const { session, warehouse } = await authorisedWarehouse(values);
  if (!warehouse) return formError(values, "warehouseRequired");

  const parsed = parseForm(zoneSchema, values);
  if (!parsed.ok) return parsed.state;

  let id: string;
  try {
    id = await getDb().$transaction(async (tx) => {
      const created = await tx.zone.create({ data: { ...parsed.data, warehouseId: warehouse.id } });
      await audit(tx, session, { action: "zone.create", entityType: "Zone", entityId: created.id, warehouseId: warehouse.id, after: snapshot(pick(created, ZONE_AUDITED)) });
      return created.id;
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { code: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/zones/${id}?notice=created`);
}

export async function updateZoneAction(_previous: FormState, formData: FormData): Promise<FormState> {
  await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const db = getDb();
  const existing = isUuid(values.id) ? await db.zone.findUnique({ where: { id: values.id } }) : null;
  if (!existing) return formError(values, "notFound");
  const session = await assertWarehouseAccess(existing.warehouseId);

  const parsed = parseForm(zoneSchema, values);
  if (!parsed.ok) return parsed.state;

  if (existing.isActive && !parsed.data.isActive) {
    const stock = await db.stockBalance.aggregate({ where: { bin: { zoneId: existing.id } }, _sum: { qtyOnHand: true } });
    if ((stock._sum.qtyOnHand?.toNumber() ?? 0) > 0) return formError(values, "zoneHasStock");
  }

  const { code: _locked, ...data } = parsed.data;
  await db.$transaction(async (tx) => {
    const updated = await tx.zone.update({ where: { id: existing.id }, data });
    await audit(tx, session, {
      action: "zone.update",
      entityType: "Zone",
      entityId: existing.id,
      warehouseId: existing.warehouseId,
      before: snapshot(pick(existing, ZONE_AUDITED)),
      after: snapshot(pick(updated, ZONE_AUDITED)),
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}/zones/${existing.id}?notice=updated`);
}
