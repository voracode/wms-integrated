"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { audit, pick, selectedIds, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { supplierSchema } from "@/lib/master-data/schemas";
import { assertPermission } from "@/lib/rbac/guards";
import { resolveTargetUnit, visibleUnitIds } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

const LIST = "/master-data/suppliers";
const OPEN_PO = ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED"] as const;
const AUDITED = ["code", "name", "contactName", "email", "phone", "addressLine1", "city", "country", "taxId", "paymentTermsDays", "leadTimeDays", "notes", "isActive"] as const;

export async function createSupplierAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(supplierSchema, values);
  if (!parsed.ok) return parsed.state;

  // Suppliers belong to one unit: the one chosen on the form (group mode) or the selected unit.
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
      const created = await tx.supplier.create({ data: { ...parsed.data, businessUnitId } });
      await audit(tx, session, { action: "supplier.create", entityType: "Supplier", entityId: created.id, after: snapshot(pick(created, AUDITED)) });
      return created.id;
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { code: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateSupplierAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  // The business code is the supplier's identity in ERP documents: it is validated
  // like any input but never written back on update (see below).
  const parsed = parseForm(supplierSchema, values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  const existing = isUuid(id) ? await db.supplier.findFirst({ where: { id, businessUnitId: { in: await visibleUnitIds() } } }) : null;
  if (!existing) return formError(values, "notFound");

  if (!parsed.data.isActive && existing.isActive) {
    const open = await db.purchaseOrder.count({ where: { supplierId: id, status: { in: [...OPEN_PO] } } });
    if (open > 0) return formError(values, "supplierHasOpenOrders");
  }

  const { code: _ignored, ...data } = parsed.data;
  await db.$transaction(async (tx) => {
    const updated = await tx.supplier.update({ where: { id }, data });
    await audit(tx, session, {
      action: "supplier.update",
      entityType: "Supplier",
      entityId: id,
      before: snapshot(pick(existing, AUDITED)),
      after: snapshot(pick(updated, AUDITED)),
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}

async function setActive(formData: FormData, active: boolean): Promise<never> {
  const session = await assertPermission("masterdata.manage");
  const ids = selectedIds(formData);
  const db = getDb();
  const units = await visibleUnitIds();

  let updated = 0;
  let skipped = 0;
  await db.$transaction(async (tx) => {
    for (const id of ids) {
      const supplier = await tx.supplier.findFirst({ where: { id, businessUnitId: { in: units } }, select: { isActive: true } });
      if (!supplier || supplier.isActive === active) continue;
      // A supplier with open orders cannot be switched off from under the warehouse.
      if (!active && (await tx.purchaseOrder.count({ where: { supplierId: id, status: { in: [...OPEN_PO] } } })) > 0) {
        skipped++;
        continue;
      }
      await tx.supplier.update({ where: { id }, data: { isActive: active } });
      await audit(tx, session, {
        action: active ? "supplier.activate" : "supplier.deactivate",
        entityType: "Supplier",
        entityId: id,
        before: { isActive: !active },
        after: { isActive: active },
      });
      updated++;
    }
  });

  revalidatePath(LIST);
  redirect(`${LIST}?notice=bulkUpdated&n=${updated}&skipped=${skipped}`);
}

export async function activateSuppliersAction(formData: FormData): Promise<void> {
  await setActive(formData, true);
}

export async function deactivateSuppliersAction(formData: FormData): Promise<void> {
  await setActive(formData, false);
}
