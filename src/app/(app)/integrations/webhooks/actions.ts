"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { formError, formValues, parseForm } from "@/lib/form-state";
import { createEndpoint, pingEndpoint, rotateEndpointSecret, setEndpointActive, updateEndpoint, type EndpointInput } from "@/lib/integration/admin";
import { ALL_EVENTS, EXPLICIT_ONLY_EVENTS, isEventType } from "@/lib/integration/catalog";
import { resolveTargetUnit } from "@/lib/unit-context";
import { isUuid, num, oneOf, text } from "@/lib/validation";

import { checkedValues, INTEGRATION_SYSTEMS, type HubFormState } from "../api-keys/_components/hub-shared";

const LIST = "/integrations/webhooks";
const EVENT_PREFIX = "event:";

const endpointSchema = z.object({
  name: text(120),
  system: oneOf(INTEGRATION_SYSTEMS),
  url: text(2048),
  timeoutMs: num({ int: true, min: 1000, max: 60_000 }),
  maxAttempts: num({ int: true, min: 1, max: 25 }),
});

/**
 * "all events" covers every event but the explicit-only ones, which stay ticked beside it when chosen; otherwise the
 * ticked events (unknown names are dropped, an empty list is refused by the caller).
 */
function eventsOf(values: Record<string, string>): string[] {
  const ticked = checkedValues(values, EVENT_PREFIX).filter(isEventType);
  if (values.allEvents === "on") return [ALL_EVENTS, ...ticked.filter((event) => EXPLICIT_ONLY_EVENTS.has(event))];
  return ticked;
}

/**
 * Header rows arrive as headerName_<n> / headerValue_<n>. A row with neither a name nor a value is an empty row and is
 * ignored; the rest is validated by the hub (name syntax, reserved names, value length, at most 20).
 */
function headerRows(values: Record<string, string>): { headers: Record<string, string>; duplicate: boolean } {
  const rows = new Map<number, { name: string; value: string }>();
  for (const [key, value] of Object.entries(values)) {
    const match = /^header(Name|Value)_(\d{1,3})$/.exec(key);
    if (!match) continue;
    const index = Number(match[2]);
    const row = rows.get(index) ?? { name: "", value: "" };
    if (match[1] === "Name") row.name = value.trim();
    else row.value = value.trim();
    rows.set(index, row);
  }
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  let duplicate = false;
  for (const index of [...rows.keys()].sort((a, b) => a - b)) {
    const { name, value } = rows.get(index)!;
    if (!name && !value) continue;
    if (seen.has(name.toLowerCase())) duplicate = true;
    seen.add(name.toLowerCase());
    headers[name] = value;
  }
  return { headers, duplicate };
}

/** Everything the three form actions share: header rows and events checked, then the typed fields. */
function readEndpointForm(values: Record<string, string>, editing: boolean):
  | { ok: true; input: EndpointInput }
  | { ok: false; state: HubFormState } {
  const parsed = parseForm(endpointSchema, values);
  if (!parsed.ok) return parsed;
  const events = eventsOf(values);
  if (events.length === 0) return { ok: false, state: formError(values, "integrationEventsInvalid", { events: "required" }) };

  // Editing keeps the stored headers unless the administrator chose to replace them.
  const replacing = !editing || values.headersMode === "replace";
  let headers: Record<string, string> | undefined;
  if (replacing) {
    const rows = headerRows(values);
    if (rows.duplicate) return { ok: false, state: formError(values, "integrationHeaderDuplicate", { headers: "invalidValue" }) };
    headers = rows.headers;
  }
  return { ok: true, input: { ...parsed.data, subscribedEvents: events, headers } };
}

export async function createEndpointAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const values = formValues(formData);
  const read = readEndpointForm(values, false);
  if (!read.ok) return read.state;

  try {
    const created = await createEndpoint(actor, { ...read.input, businessUnitId: await resolveTargetUnit(values.businessUnitId) });
    revalidatePath(LIST);
    // The signing secret travels back in this result only: no redirect, no URL, no cookie.
    return { status: "idle", secret: created.secret };
  } catch (error) {
    return domainFormState(values, error);
  }
}

export async function updateEndpointAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  const read = readEndpointForm(values, true);
  if (!read.ok) return read.state;
  if (!isUuid(id)) return formError(values, "notFound");

  try {
    await updateEndpoint(actor, id, read.input);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}

/** A new signing secret, returned for a single display. The old one stops signing at once. */
export async function rotateEndpointSecretAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    const rotated = await rotateEndpointSecret(actor, id);
    revalidatePath(`${LIST}/${id}`);
    return { status: "idle", secret: rotated.secret };
  } catch (error) {
    return domainFormState({}, error);
  }
}

/** Switch off (after a confirmation in the browser). Returns only an error: success redirects. */
export async function disableEndpointAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    await setEndpointActive(actor, id, false);
  } catch (error) {
    return domainFormState({}, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=endpointDisabled`);
}

/** Switch on: a plain form button. Also clears the circuit breaker and releases the deliveries it was holding. */
export async function enableEndpointAction(formData: FormData): Promise<void> {
  const actor = await currentActor("integrations.manage");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;
  try {
    await setEndpointActive(actor, id, true);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${page}?notice=endpointEnabled`);
}

/** Send a test event now. Returns the delivery so the screen can link to it. */
export async function pingEndpointAction(_previous: HubFormState, formData: FormData): Promise<HubFormState> {
  const actor = await currentActor("integrations.manage");
  const id = formValues(formData).id ?? "";
  if (!isUuid(id)) return formError({}, "notFound");

  try {
    const sent = await pingEndpoint(actor, id);
    revalidatePath(`${LIST}/${id}`);
    return { status: "idle", deliveryId: sent.deliveryId };
  } catch (error) {
    return domainFormState({}, error);
  }
}
