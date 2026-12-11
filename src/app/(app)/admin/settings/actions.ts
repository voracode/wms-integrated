"use server";

import { revalidatePath } from "next/cache";

import { currentActor, domainFormState } from "@/lib/actions/actor";
import { definitionOf, type SettingKind } from "@/lib/admin/setting-definitions";
import { updateSetting } from "@/lib/admin/settings";
import { formError, formValues } from "@/lib/form-state";

import type { SettingFormState } from "./setting-shared";

const PATH = "/admin/settings";

/** "12,5" and "12.5" are the same number to the person typing; anything else is left for the setting's own rule to refuse. */
const asNumber = (value: string | undefined): number => Number((value ?? "").trim().replace(",", "."));

/**
 * The form's fields → the raw text `updateSetting` expects. Two kinds are JSON in the store (`{"a":80,"b":95}` and
 * `{"code":"1300","name":"Inventory"}`): the administrator never types JSON, it is built here from the separate fields.
 * A blank or non-numeric threshold becomes null, which the setting's rule refuses.
 */
function rawFor(kind: SettingKind, values: Record<string, string>): string {
  switch (kind) {
    case "boolean":
      return values.value === "on" ? "true" : "false";
    case "abcThresholds": {
      const a = asNumber(values.a);
      const b = asNumber(values.b);
      return JSON.stringify({ a: Number.isFinite(a) && (values.a ?? "").trim() !== "" ? a : null, b: Number.isFinite(b) && (values.b ?? "").trim() !== "" ? b : null });
    }
    case "glAccount":
      return JSON.stringify({ code: values.code ?? "", name: values.name ?? "" });
    default:
      return values.value ?? "";
  }
}

export async function updateSettingAction(_previous: SettingFormState, formData: FormData): Promise<SettingFormState> {
  const actor = await currentActor("settings.manage");
  const values = formValues(formData);
  const key = values.key ?? "";
  const definition = definitionOf(key);
  if (!definition) return formError(values, "notFound");

  try {
    await updateSetting(actor, key, rawFor(definition.kind, values));
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(PATH);
  return { status: "idle", saved: true };
}
