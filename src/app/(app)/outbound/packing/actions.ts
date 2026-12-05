"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { closePackage, discardPackage, openPackage, removePackItem, scanPackItem } from "@/lib/outbound/packing";
import { isUuid, optionalNum, uuid } from "@/lib/validation";

const LIST = "/outbound/packing";

/** Open a carton for an order that has been picked (or go back to the one already open). */
export async function openPackageAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.pack");
  const orderId = String(formData.get("orderId") ?? "");
  if (!isUuid(orderId)) redirect(LIST);
  const page = `${LIST}/${orderId}`;

  try {
    await openPackage(actor, orderId);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(page);
}

// ── scanning (called from the pack station) ──────────────────────────────────

const scanSchema = z.object({
  packageId: z.uuid(),
  code: z.string().trim().min(1).max(80),
  qty: z.number().int().min(1).max(10_000).optional(),
  serialNo: z.string().trim().min(1).max(80).optional(),
});

export type PackScanFromClient = z.input<typeof scanSchema>;

/** One scan (or a keyed quantity of the same item) into the open carton. No revalidatePath: the screen refreshes itself. */
export async function scanPackAction(input: PackScanFromClient): Promise<ActionResult<{ sku: string; units: number }>> {
  const parsed = scanSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidQuantity", params: {} };
  // The session check is inside toResult: an expired session is an answer the scan screen can show, not a crash.
  return toResult(async () => scanPackItem(await currentActor("outbound.pack"), parsed.data));
}

export async function removePackItemAction(itemId: string): Promise<ActionResult> {
  if (!isUuid(itemId)) return { ok: false, error: "notFound", params: {} };
  return toResult(async () => removePackItem(await currentActor("outbound.pack"), itemId).then(() => undefined));
}

// ── closing and discarding ───────────────────────────────────────────────────

const closeSchema = z.object({
  packageId: uuid,
  weightKg: optionalNum({ min: 0, exclusiveMin: true, max: 100_000 }),
  lengthCm: optionalNum({ min: 0, exclusiveMin: true, max: 1000 }),
  widthCm: optionalNum({ min: 0, exclusiveMin: true, max: 1000 }),
  heightCm: optionalNum({ min: 0, exclusiveMin: true, max: 1000 }),
});

export async function closePackageAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("outbound.pack");
  const values = formValues(formData);
  const parsed = parseForm(closeSchema, values);
  if (!parsed.ok) return parsed.state;

  const pkg = await getDb().package.findUnique({ where: { id: parsed.data.packageId }, select: { salesOrderId: true } });
  if (!pkg) return formError(values, "notFound");

  let orderPacked: boolean;
  try {
    orderPacked = (await closePackage(actor, parsed.data)).orderPacked;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  revalidatePath("/outbound/orders");
  redirect(`${LIST}/${pkg.salesOrderId}?notice=${orderPacked ? "orderPacked" : "cartonClosed"}`);
}

export async function discardPackageAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.pack");
  const packageId = String(formData.get("packageId") ?? "");
  if (!isUuid(packageId)) redirect(LIST);

  const pkg = await getDb().package.findUnique({ where: { id: packageId }, select: { salesOrderId: true } });
  if (!pkg) redirect(LIST);
  const page = `${LIST}/${pkg.salesOrderId}`;

  try {
    await discardPackage(actor, packageId);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${page}?notice=cartonDiscarded`);
}
