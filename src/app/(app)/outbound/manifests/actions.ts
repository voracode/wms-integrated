"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { formValues, parseForm, type FormState } from "@/lib/form-state";
import { addShipmentToManifest, closeManifest, createManifest, discardManifest, handOverManifest, removeShipmentFromManifest, reopenManifest } from "@/lib/outbound/shipping";
import { isUuid, uuid } from "@/lib/validation";

const LIST = "/outbound/manifests";

// ── create ───────────────────────────────────────────────────────────────────

const createSchema = z.object({ warehouseId: uuid, courierId: uuid });

export async function createManifestAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("outbound.ship");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;

  let id: string;
  try {
    id = (await createManifest(actor, parsed.data)).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=manifestCreated`);
}

// ── open manifest: scanning parcels onto it (called from the scan screen) ────

const addSchema = z.object({ manifestId: z.uuid(), awb: z.string().trim().min(1).max(80) });

/** Scan one parcel's AWB onto the open manifest. The screen refreshes itself afterwards. */
export async function addToManifestAction(input: z.input<typeof addSchema>): Promise<ActionResult<{ shipmentNumber: string }>> {
  const parsed = addSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "awbUnknown", params: {} };
  return toResult(async () => addShipmentToManifest(await currentActor("outbound.ship"), parsed.data.manifestId, parsed.data.awb));
}

export async function removeFromManifestAction(manifestId: string, shipmentId: string): Promise<ActionResult> {
  if (!isUuid(manifestId) || !isUuid(shipmentId)) return { ok: false, error: "notFound", params: {} };
  return toResult(async () => removeShipmentFromManifest(await currentActor("outbound.ship"), manifestId, shipmentId).then(() => undefined));
}

// ── transitions (plain forms with a hidden id) ───────────────────────────────

async function transition(formData: FormData, run: (id: string) => Promise<void>, notice: string, to: "page" | "list" = "page"): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;
  try {
    await run(id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath(page);
  redirect(`${to === "list" ? LIST : page}?notice=${notice}`);
}

export async function closeManifestAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.ship");
  await transition(formData, (id) => closeManifest(actor, id), "manifestClosed");
}

export async function reopenManifestAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.ship");
  await transition(formData, (id) => reopenManifest(actor, id), "manifestReopened");
}

export async function discardManifestAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.ship");
  await transition(formData, (id) => discardManifest(actor, id), "manifestDiscarded", "list");
}

// ── handover (called from the handover screen) ───────────────────────────────

const handoverSchema = z.object({
  manifestId: z.uuid(),
  scannedAwbs: z.array(z.string().trim().min(1).max(80)).max(1000),
  driverName: z.string().trim().min(1).max(120),
  vehiclePlate: z.string().trim().max(40).optional(),
  receivedByName: z.string().trim().min(1).max(120),
  /** The service validates the exact PNG data-URL shape; this only bounds what is parsed at all. */
  signatureData: z.string().max(150_000).nullable().optional(),
});

export type HandoverFromClient = z.input<typeof handoverSchema>;

/**
 * Hand the closed manifest to the courier: the scanned parcels must be exactly the manifest's, names are required, the
 * drawn signature is optional. All or nothing; the screen refreshes into the read-only summary afterwards.
 */
export async function handOverAction(input: HandoverFromClient): Promise<ActionResult<{ shipments: number; units: number }>> {
  const parsed = handoverSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "handoverNamesRequired", params: {} };

  // Inside toResult: a session that expired mid-handover must not throw away the scanned parcels and the signature.
  const result = await toResult(async () => handOverManifest(await currentActor("outbound.ship"), parsed.data));
  if (result.ok) {
    // Not the manifest's own page: the screen navigates to it itself, once it has shown that the handover went through.
    revalidatePath(LIST);
    revalidatePath("/outbound/orders");
    revalidatePath("/outbound/shipping");
  }
  return result;
}
