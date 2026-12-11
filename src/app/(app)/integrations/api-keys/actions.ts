"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainFormState } from "@/lib/actions/actor";
import { endOfDiliDay, parseDiliLocal } from "@/lib/datetime";
import { formError, formValues, parseForm } from "@/lib/form-state";
import { createApiKey, revokeApiKey, rotateApiKey, updateApiKey } from "@/lib/integration/admin";
import { isApiScope } from "@/lib/integration/catalog";
import { resolveTargetUnit } from "@/lib/unit-context";
import { checkbox, isUuid, num, oneOf, optionalText, text } from "@/lib/validation";

import { checkedValues, INTEGRATION_SYSTEMS, type HubFormState } from "./_components/hub-shared";

const LIST = "/integrations/api-keys";
const SCOPE_PREFIX = "scope:";

/** The expiry is a calendar day typed in Dili time; the key works through the end of that day. Empty = never expires. */
const expiryDay = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === "") return null;
    try {
      return endOfDiliDay(parseDiliLocal(value));
    } catch {
      ctx.addIssue({ code: "custom", message: "invalidDate" });
      return z.NEVER;
    }
  });

const keySchema = z.object({
  name: text(120),
  rateLimitPerMinute: num({ int: true, min: 1, max: 100_000 }),
  expiresOn: expiryDay,
  /** Channel codes separated by commas or spaces; empty = every channel. */
  channels: optionalText(1000),
  isActive: checkbox,
});

const channelsOf = (value: string | null | undefined): string[] => (value ?? "").split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean);

const createSchema = keySchema.extend({ system: oneOf(INTEGRATION_SYSTEMS) });

/** The scopes ticked in the form; unknown names are dropped (the service rejects an empty list). */
const scopesOf = (values: Record<string, string>): string[] => checkedValues(values, SCOPE_PREFIX).filter(isApiScope);

export async function createApiKeyAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;
  const scopes = scopesOf(values);
  if (scopes.length === 0) return formError(values, "integrationScopesInvalid", { scopes: "required" });

  try {
    const created = await createApiKey(actor, {
      businessUnitId: await resolveTargetUnit(values.businessUnitId),
      name: parsed.data.name,
      system: parsed.data.system,
      scopes,
      rateLimitPerMinute: parsed.data.rateLimitPerMinute,
      expiresAt: parsed.data.expiresOn,
      allowedChannels: channelsOf(parsed.data.channels),
    });
    revalidatePath(LIST);
    // The full key travels back in this result only: no redirect, no URL, no cookie.
    return { status: "idle", secret: created.key };
  } catch (error) {
    return domainFormState(values, error);
  }
}

export async function updateApiKeyAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  const parsed = parseForm(keySchema, values);
  if (!parsed.ok) return parsed.state;
  if (!isUuid(id)) return formError(values, "notFound");
  const scopes = scopesOf(values);
  if (scopes.length === 0) return formError(values, "integrationScopesInvalid", { scopes: "required" });

  try {
    await updateApiKey(actor, id, {
      name: parsed.data.name,
      scopes,
      rateLimitPerMinute: parsed.data.rateLimitPerMinute,
      expiresAt: parsed.data.expiresOn,
      allowedChannels: channelsOf(parsed.data.channels),
      isActive: parsed.data.isActive,
    });
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}

/** Issue a new secret for the same key. The old one stops working at once; the new one is returned for a single display. */
export async function rotateApiKeyAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    const rotated = await rotateApiKey(actor, id);
    revalidatePath(LIST);
    revalidatePath(`${LIST}/${id}`);
    return { status: "idle", secret: rotated.key };
  } catch (error) {
    return domainFormState({}, error);
  }
}

/** Revoking is final: the key can never be used or switched on again. */
export async function revokeApiKeyAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    await revokeApiKey(actor, id);
  } catch (error) {
    return domainFormState({}, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=apiKeyRevoked`);
}
