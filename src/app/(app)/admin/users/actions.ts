"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { checkedValues, type HubFormState } from "@/app/(app)/integrations/api-keys/_components/hub-shared";
import { currentActor, domainFormState } from "@/lib/actions/actor";
import { createUser, resetUserPassword, setUserActive, unlockUser, updateUser } from "@/lib/admin/users";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { ROLES } from "@/lib/rbac/permissions";
import { checkbox, isUuid, oneOf, optionalText, optionalUuid, text } from "@/lib/validation";
import { locales } from "@/i18n/config";

const LIST = "/admin/users";
const WAREHOUSE_PREFIX = "warehouse:";
const UNIT_PREFIX = "unit:";

const emailField = z
  .string()
  .trim()
  .min(1, "required")
  .max(320, "maxLength:320")
  .pipe(z.email("invalidEmail"))
  .transform((value) => value.toLowerCase());

/** Everything about a user except the email, which is typed once and never changes. */
const detailsShape = {
  name: text(120),
  role: oneOf(ROLES),
  employeeCode: optionalText(40),
  phone: optionalText(40),
  locale: oneOf(locales),
  allWarehouses: checkbox,
  allBusinessUnits: checkbox,
  defaultWarehouseId: optionalUuid,
};
const createSchema = z.object({ email: emailField, ...detailsShape });
const updateSchema = z.object(detailsShape);

type Details = z.output<typeof updateSchema>;

/** The service's input from the parsed form: the ticked warehouses are fields named `warehouse:<id>`, the ticked units `unit:<id>`. */
function assignment(details: Details, values: Record<string, string>) {
  return {
    name: details.name,
    role: details.role,
    employeeCode: details.employeeCode ?? undefined,
    phone: details.phone ?? undefined,
    locale: details.locale,
    allWarehouses: details.allWarehouses,
    warehouseIds: checkedValues(values, WAREHOUSE_PREFIX).filter(isUuid),
    allBusinessUnits: details.allBusinessUnits,
    businessUnitIds: checkedValues(values, UNIT_PREFIX).filter(isUuid),
    defaultWarehouseId: details.defaultWarehouseId,
  };
}

/**
 * Creates the account. The temporary password travels back in this result only (no redirect, no URL, no cookie), is
 * shown once, and is never stored or logged in clear.
 */
export async function createUserAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("users.manage");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;

  try {
    const created = await createUser(actor, { email: parsed.data.email, ...assignment(parsed.data, values) });
    revalidatePath(LIST);
    return { status: "idle", secret: created.temporaryPassword };
  } catch (error) {
    return domainFormState(values, error);
  }
}

export async function updateUserAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("users.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  const parsed = parseForm(updateSchema, values);
  if (!parsed.ok) return parsed.state;
  if (!isUuid(id)) return formError(values, "notFound");

  try {
    await updateUser(actor, id, assignment(parsed.data, values));
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}

/** Deactivate (`active=false`) or reactivate (`active=true`). Behind a confirmation in the screen. */
export async function setUserActiveAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("users.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id) || (values.active !== "true" && values.active !== "false")) return formError({}, "notFound");
  const active = values.active === "true";

  try {
    await setUserActive(actor, id, active);
  } catch (error) {
    return domainFormState({}, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=${active ? "activated" : "deactivated"}`);
}

/** New temporary password for the user, returned for a single display. */
export async function resetUserPasswordAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("users.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    const reset = await resetUserPassword(actor, id);
    revalidatePath(LIST);
    revalidatePath(`${LIST}/${id}`);
    return { status: "idle", secret: reset.temporaryPassword };
  } catch (error) {
    return domainFormState({}, error);
  }
}

export async function unlockUserAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("users.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    await unlockUser(actor, id);
  } catch (error) {
    return domainFormState({}, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=userUnlocked`);
}
