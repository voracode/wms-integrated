"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { audit, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { brandCode } from "@/lib/master-data/brands";
import { assertPermission } from "@/lib/rbac/guards";
import { resolveTargetUnit, visibleUnitIds } from "@/lib/unit-context";
import { isUuid, optionalText, text } from "@/lib/validation";

const PAGE = "/master-data/skus/brands";

/** A logo is a file served by the app (`/brand/…`) or an https address. */
const logoUrl = optionalText(300).refine((value) => !value || /^\/[A-Za-z0-9._\-/]+$/.test(value) || /^https:\/\/\S+$/.test(value), { message: "invalidValue" });

const brandSchema = z.object({ name: text(120), logoUrl });

/** A brand of one unit: the one chosen on the form (group mode) or the selected unit. Its code comes from its name. */
export async function createBrandAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(brandSchema, values);
  if (!parsed.ok) return parsed.state;
  const code = brandCode(parsed.data.name);
  if (!code) return formError(values, "invalidValue", { name: "invalidValue" });

  let businessUnitId: string;
  try {
    businessUnitId = await resolveTargetUnit(values.businessUnitId || null);
  } catch (error) {
    if (error instanceof DomainError) return formError(values, error.code, { businessUnitId: "invalidValue" });
    throw error;
  }

  try {
    await getDb().$transaction(async (tx) => {
      const created = await tx.brand.create({ data: { businessUnitId, code, name: parsed.data.name, logoUrl: parsed.data.logoUrl || null } });
      await audit(tx, session, { action: "brand.create", entityType: "Brand", entityId: created.id, after: snapshot(created) });
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { name: "duplicate" });
    throw error;
  }

  revalidatePath(PAGE);
  redirect(`${PAGE}?notice=created`);
}

/** Switch a brand of a unit in scope on or off. SKUs keep their brand; a switched-off brand is only hidden from choices. */
export async function toggleBrandAction(formData: FormData): Promise<void> {
  const session = await assertPermission("masterdata.manage");
  const id = formValues(formData).id;
  if (!isUuid(id)) redirect(PAGE);
  const units = await visibleUnitIds();

  await getDb().$transaction(async (tx) => {
    const brand = await tx.brand.findFirst({ where: { id, businessUnitId: { in: units } } });
    if (!brand) return;
    await tx.brand.update({ where: { id }, data: { isActive: !brand.isActive } });
    await audit(tx, session, { action: brand.isActive ? "brand.deactivate" : "brand.activate", entityType: "Brand", entityId: id, before: { isActive: brand.isActive }, after: { isActive: !brand.isActive } });
  });

  revalidatePath(PAGE);
  redirect(`${PAGE}?notice=updated`);
}
