"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainFormState } from "@/lib/actions/actor";
import { createBusinessUnit, updateBusinessUnit, type BusinessUnitInput } from "@/lib/admin/business-units";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { checkbox, isUuid, optionalText, text } from "@/lib/validation";

const LIST = "/admin/business-units";

/** A logo is a file served by the app (`/brand/…`) or an https address. */
const logoUrl = optionalText(300).refine((value) => !value || /^\/[A-Za-z0-9._\-/]+$/.test(value) || /^https:\/\/\S+$/.test(value), { message: "invalidValue" });

const unitShape = {
  name: text(80),
  legalName: text(160),
  taxId: optionalText(40),
  logoUrl,
  accentColor: optionalText(7).refine((value) => !value || /^#[0-9A-Fa-f]{6}$/.test(value), { message: "invalidValue" }),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "invalidValue"),
  isActive: checkbox,
};
const createSchema = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, "invalidValue"), ...unitShape });
const updateSchema = z.object(unitShape);

export async function createBusinessUnitAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("settings.manage");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;

  let id: string;
  try {
    ({ id } = await createBusinessUnit(actor, parsed.data as BusinessUnitInput));
  } catch (error) {
    return domainFormState(values, error);
  }
  // The unit switcher of every page lists the units.
  revalidatePath("/", "layout");
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateBusinessUnitAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("settings.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");
  const parsed = parseForm(updateSchema, values);
  if (!parsed.ok) return parsed.state;

  try {
    await updateBusinessUnit(actor, id, parsed.data as BusinessUnitInput);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath("/", "layout");
  redirect(`${LIST}/${id}?notice=updated`);
}
