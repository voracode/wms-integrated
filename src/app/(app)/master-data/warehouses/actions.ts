"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { audit, pick, selectedIds, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { provisionStandardLayout } from "@/lib/master-data/warehouse-layout";
import { warehouseSchema } from "@/lib/master-data/schemas";
import { assertPermission } from "@/lib/rbac/guards";
import { resolveTargetUnit, visibleUnitIds } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

const LIST = "/master-data/warehouses";
const OPEN_PO = ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED"] as const;
const OPEN_ORDER = ["PENDING", "ALLOCATED", "PARTIALLY_ALLOCATED", "BACKORDER", "PICKING", "PICKED", "PACKING", "PACKED"] as const;
const AUDITED = ["code", "name", "addressLine1", "addressLine2", "city", "municipality", "postalCode", "country", "contactName", "contactPhone", "contactEmail", "externalId", "isActive"] as const;

/** Why a warehouse cannot be switched off right now, or null when it is safe. */
async function deactivationBlocker(db: ReturnType<typeof getDb>, warehouseId: string): Promise<"warehouseHasStock" | "warehouseHasOpenDocs" | null> {
  const stock = await db.stockBalance.aggregate({ where: { warehouseId }, _sum: { qtyOnHand: true } });
  if ((stock._sum.qtyOnHand?.toNumber() ?? 0) > 0) return "warehouseHasStock";
  const [pos, orders, receipts, putaway] = await Promise.all([
    db.purchaseOrder.count({ where: { warehouseId, status: { in: [...OPEN_PO] } } }),
    db.salesOrder.count({ where: { warehouseId, status: { in: [...OPEN_ORDER] } } }),
    // Receipts still being counted, inspected or put away: their goods are in this warehouse's dock.
    db.goodsReceipt.count({ where: { warehouseId, status: { in: ["RECEIVING", "QC_PENDING", "PUTAWAY_PENDING"] } } }),
    db.putawayTask.count({ where: { warehouseId, status: { in: ["PENDING", "IN_PROGRESS"] } } }),
  ]);
  // Transfers and cycle counts (Phase 4) must be added here when those screens exist.
  return pos + orders + receipts + putaway > 0 ? "warehouseHasOpenDocs" : null;
}

export async function createWarehouseAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("warehouses.manage");
  const values = formValues(formData);
  const parsed = parseForm(warehouseSchema, values);
  if (!parsed.ok) return parsed.state;
  const provision = values.provisionLayout === "on";

  // A warehouse belongs to one unit (in the Vorakai building, a unit's own logical warehouse): the one chosen on
  // the form (group mode) or the selected unit.
  let businessUnitId: string;
  try {
    businessUnitId = await resolveTargetUnit(values.businessUnitId || null);
  } catch (error) {
    if (error instanceof DomainError) return formError(values, error.code, { businessUnitId: "invalidValue" });
    throw error;
  }

  let id: string;
  try {
    id = await getDb().$transaction(async (tx) => {
      const created = await tx.warehouse.create({ data: { ...parsed.data, businessUnitId } });
      const bins = provision ? await provisionStandardLayout(tx, created) : 0;
      await audit(tx, session, {
        action: "warehouse.create",
        entityType: "Warehouse",
        entityId: created.id,
        warehouseId: created.id,
        after: snapshot(pick(created, AUDITED)),
        metadata: { standardLayout: provision, binsCreated: bins },
      });
      return created.id;
    });
  } catch (error) {
    const fields = uniqueViolation(error);
    if (fields) return formError(values, "duplicateCode", { [fields.some((f) => f.includes("externalId")) ? "externalId" : "code"]: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateWarehouseAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("warehouses.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  const parsed = parseForm(warehouseSchema, values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  const existing = isUuid(id) ? await db.warehouse.findFirst({ where: { id, businessUnitId: { in: await visibleUnitIds() } } }) : null;
  if (!existing) return formError(values, "notFound");

  if (existing.isActive && !parsed.data.isActive) {
    const blocker = await deactivationBlocker(db, id);
    if (blocker) return formError(values, blocker);
  }

  const { code: _locked, ...data } = parsed.data;
  try {
    await db.$transaction(async (tx) => {
      const updated = await tx.warehouse.update({ where: { id }, data });
      await audit(tx, session, {
        action: "warehouse.update",
        entityType: "Warehouse",
        entityId: id,
        warehouseId: id,
        before: snapshot(pick(existing, AUDITED)),
        after: snapshot(pick(updated, AUDITED)),
      });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { externalId: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}

async function setActive(formData: FormData, active: boolean): Promise<never> {
  const session = await assertPermission("warehouses.manage");
  const db = getDb();
  const units = await visibleUnitIds();
  let updated = 0;
  let skipped = 0;

  for (const id of selectedIds(formData)) {
    const warehouse = await db.warehouse.findFirst({ where: { id, businessUnitId: { in: units } }, select: { isActive: true } });
    if (!warehouse || warehouse.isActive === active) continue;
    if (!active && (await deactivationBlocker(db, id))) {
      skipped++;
      continue;
    }
    await db.$transaction(async (tx) => {
      await tx.warehouse.update({ where: { id }, data: { isActive: active } });
      await audit(tx, session, {
        action: active ? "warehouse.activate" : "warehouse.deactivate",
        entityType: "Warehouse",
        entityId: id,
        warehouseId: id,
        before: { isActive: !active },
        after: { isActive: active },
      });
    });
    updated++;
  }

  revalidatePath(LIST);
  redirect(`${LIST}?notice=bulkUpdated&n=${updated}&skipped=${skipped}`);
}

export async function activateWarehousesAction(formData: FormData): Promise<void> {
  await setActive(formData, true);
}

export async function deactivateWarehousesAction(formData: FormData): Promise<void> {
  await setActive(formData, false);
}

// ── staff access (who may work in this warehouse) ────────────────────────────

const assignmentSchema = z.object({ warehouseId: z.uuid(), userId: z.uuid() });

export async function assignUserAction(formData: FormData): Promise<void> {
  const session = await assertPermission("warehouses.manage");
  const parsed = assignmentSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  const { warehouseId, userId } = parsed.data;

  const db = getDb();
  const [warehouse, user] = await Promise.all([
    db.warehouse.findFirst({ where: { id: warehouseId, businessUnitId: { in: await visibleUnitIds() } }, select: { id: true } }),
    db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } }),
  ]);
  if (!warehouse || !user) redirect(LIST);

  await db.$transaction(async (tx) => {
    await tx.userWarehouse.upsert({
      where: { userId_warehouseId: { userId, warehouseId } },
      create: { userId, warehouseId },
      update: {},
    });
    await audit(tx, session, {
      action: "warehouse.user.assign",
      entityType: "Warehouse",
      entityId: warehouseId,
      warehouseId,
      after: { userId, email: user.email },
    });
  });

  revalidatePath(`${LIST}/${warehouseId}`);
  redirect(`${LIST}/${warehouseId}?notice=userAssigned`);
}

export async function unassignUserAction(formData: FormData): Promise<void> {
  const session = await assertPermission("warehouses.manage");
  const parsed = assignmentSchema.safeParse(formValues(formData));
  if (!parsed.success) redirect(LIST);
  const { warehouseId, userId } = parsed.data;

  const db = getDb();
  if (!(await db.warehouse.findFirst({ where: { id: warehouseId, businessUnitId: { in: await visibleUnitIds() } }, select: { id: true } }))) redirect(LIST);
  await db.$transaction(async (tx) => {
    const removed = await tx.userWarehouse.deleteMany({ where: { userId, warehouseId } });
    if (removed.count > 0) {
      await audit(tx, session, {
        action: "warehouse.user.unassign",
        entityType: "Warehouse",
        entityId: warehouseId,
        warehouseId,
        before: { userId },
      });
    }
  });

  revalidatePath(`${LIST}/${warehouseId}`);
  redirect(`${LIST}/${warehouseId}?notice=userUnassigned`);
}
