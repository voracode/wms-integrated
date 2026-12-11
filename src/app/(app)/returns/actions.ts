"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { RmaReason } from "@/generated/prisma/client";
import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import {
  authorizeRma,
  cancelRma,
  closeRmaReceiving,
  createRma,
  decideRma,
  inspectRma,
  receiveRma,
  rejectRma,
  type RmaDecisionInput,
  type RmaInspectionInput,
  type RmaReceiptInput,
} from "@/lib/outbound/returns";
import { isUuid, oneOf, optionalEmail, optionalText, uuid } from "@/lib/validation";

const LIST = "/returns";

/** Most lines one form may carry: far above any real order, low enough that a forged form cannot flood the server. */
const MAX_FORM_LINES = 500;
const MAX_SERIAL_LENGTH = 80;
/** A quantity as typed: whole or up to three decimals, no signs, no exponents. */
const QUANTITY = /^\d{1,10}(\.\d{1,3})?$/;

const REASONS = ["DEFECTIVE", "WRONG_ITEM", "DAMAGED_IN_TRANSIT", "NOT_AS_DESCRIBED", "CHANGED_MIND", "EXPIRED", "OTHER"] as const satisfies readonly RmaReason[];
const DISPOSITIONS = ["RESTOCK", "RETURN_TO_SUPPLIER", "WRITE_OFF"] as const;

/** Line ids named by the fields `<prefix>_<lineId>` of a submitted form, in a stable order and bounded. */
function lineIds(values: Record<string, string>, prefixes: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const key of Object.keys(values)) {
    const split = key.indexOf("_");
    if (split < 1 || !prefixes.includes(key.slice(0, split))) continue;
    const id = key.slice(split + 1);
    if (isUuid(id)) ids.add(id);
    if (ids.size > MAX_FORM_LINES) break;
  }
  return [...ids].slice(0, MAX_FORM_LINES);
}

/** Serial numbers as typed: one per line, or separated by commas or semicolons. Blanks are dropped, duplicates are kept so they can be reported. */
const splitSerials = (text: string): string[] =>
  text
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** A typed quantity: blank counts as zero. Returns null when it is not a plain non-negative number. */
function readQuantity(raw: string | undefined): number | null {
  const text = (raw ?? "").trim().replace(",", ".");
  if (text === "") return 0;
  return QUANTITY.test(text) ? Number(text) : null;
}

// ── create ───────────────────────────────────────────────────────────────────

const createSchema = z.object({
  salesOrderId: uuid,
  reason: z.string().trim().min(1, "required").pipe(oneOf(REASONS)),
  externalRef: optionalText(80),
  customerName: optionalText(160),
  customerEmail: optionalEmail,
  customerPhone: optionalText(40),
});

export async function createRmaAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("rma.intake");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;

  // Fields arrive as qty_<orderLineId> and serials_<orderLineId>; a blank quantity means "not returning this line".
  const lines: { salesOrderLineId: string; qty: number; serialNos?: string[] }[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const id of lineIds(values, ["qty", "serials"])) {
    const raw = (values[`qty_${id}`] ?? "").trim().replace(",", ".");
    if (raw === "" || Number(raw) === 0) continue;
    if (!QUANTITY.test(raw)) {
      fieldErrors[`qty_${id}`] = "invalidNumber";
      continue;
    }
    const qty = Number(raw);
    const serialNos = splitSerials(values[`serials_${id}`] ?? "");
    if (serialNos.length > 0) {
      if (!Number.isInteger(qty)) {
        fieldErrors[`qty_${id}`] = "integer";
        continue;
      }
      if (serialNos.some((s) => s.length > MAX_SERIAL_LENGTH)) {
        fieldErrors[`serials_${id}`] = `maxLength:${MAX_SERIAL_LENGTH}`;
        continue;
      }
      if (new Set(serialNos).size !== serialNos.length) {
        fieldErrors[`serials_${id}`] = "duplicate";
        continue;
      }
      if (serialNos.length !== qty) {
        fieldErrors[`serials_${id}`] = `serialsExact:${qty}`;
        continue;
      }
    }
    lines.push({ salesOrderLineId: id, qty, ...(serialNos.length > 0 ? { serialNos } : {}) });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };
  if (lines.length === 0) return formError(values, "rmaNeedsLines");

  let id: string;
  try {
    id = (await createRma(actor, { ...parsed.data, lines })).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=rmaCreated`);
}

// ── transitions (plain forms with a hidden id) ───────────────────────────────

async function transition(formData: FormData, run: (id: string) => Promise<unknown>, notice: string): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;
  try {
    await run(id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${page}?notice=${notice}`);
}

export async function authorizeRmaAction(formData: FormData): Promise<void> {
  const actor = await currentActor("rma.decide");
  await transition(formData, (id) => authorizeRma(actor, id), "rmaAuthorized");
}

export async function rejectRmaAction(formData: FormData): Promise<void> {
  const actor = await currentActor("rma.decide");
  const reason = String(formData.get("reason") ?? "");
  await transition(formData, (id) => rejectRma(actor, id, reason), "rmaRejected");
}

export async function cancelRmaAction(formData: FormData): Promise<void> {
  const actor = await currentActor("rma.intake");
  await transition(formData, (id) => cancelRma(actor, id), "rmaCancelled");
}

export async function closeRmaReceivingAction(formData: FormData): Promise<void> {
  const actor = await currentActor("rma.decide");
  await transition(formData, (id) => closeRmaReceiving(actor, id), "rmaReceivingClosed");
}

// ── receive ──────────────────────────────────────────────────────────────────

export async function receiveRmaAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("rma.intake");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");

  // Counted goods arrive as qty_<lineId>; a serial-numbered unit is scanned as serial_<lineId> and counts as one.
  const receipts: RmaReceiptInput[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const lineId of lineIds(values, ["qty", "serial"])) {
    const serialNo = (values[`serial_${lineId}`] ?? "").trim();
    if (serialNo) {
      if (serialNo.length > MAX_SERIAL_LENGTH) fieldErrors[`serial_${lineId}`] = `maxLength:${MAX_SERIAL_LENGTH}`;
      else receipts.push({ lineId, qty: 1, serialNo });
      continue;
    }
    const qty = readQuantity(values[`qty_${lineId}`]);
    if (qty === null) fieldErrors[`qty_${lineId}`] = "invalidNumber";
    else if (qty > 0) receipts.push({ lineId, qty });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };
  if (receipts.length === 0) return formError(values, "nothingToReceive");

  let result: { status: string; units: number };
  try {
    result = await receiveRma(actor, id, receipts);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  const units = Math.min(999_999, Math.max(0, Math.floor(result.units)));
  redirect(`${LIST}/${id}?notice=${result.status === "RECEIVED" ? "rmaReceived" : "rmaReceivedPartial"}&n=${units}`);
}

// ── inspect ──────────────────────────────────────────────────────────────────

export async function inspectRmaAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("rma.inspect");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");

  // disposition_<lineId>, notes_<lineId>, supplier_<lineId>; a line left without a disposition stays open.
  const inspections: RmaInspectionInput[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const lineId of lineIds(values, ["disposition"])) {
    const disposition = (values[`disposition_${lineId}`] ?? "").trim();
    if (!disposition) continue;
    if (!(DISPOSITIONS as readonly string[]).includes(disposition)) {
      fieldErrors[`disposition_${lineId}`] = "invalidValue";
      continue;
    }
    const notes = (values[`notes_${lineId}`] ?? "").trim();
    if (notes.length > 500) {
      fieldErrors[`notes_${lineId}`] = "maxLength:500";
      continue;
    }
    const supplierId = (values[`supplier_${lineId}`] ?? "").trim();
    if (disposition === "RETURN_TO_SUPPLIER" && !isUuid(supplierId)) {
      fieldErrors[`supplier_${lineId}`] = "required";
      continue;
    }
    inspections.push({
      lineId,
      disposition: disposition as RmaInspectionInput["disposition"],
      notes: notes || null,
      supplierId: disposition === "RETURN_TO_SUPPLIER" ? supplierId : null,
    });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };
  if (inspections.length === 0) return formError(values, "rmaNothingInspected");

  try {
    await inspectRma(actor, id, inspections);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=rmaInspected`);
}

// ── decide ───────────────────────────────────────────────────────────────────

export async function decideRmaAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("rma.decide");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");

  // restock_<lineId>, toSupplier_<lineId>, writeOff_<lineId>, bin_<lineId>; blank quantities count as zero.
  const decisions: RmaDecisionInput[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const lineId of lineIds(values, ["restock", "toSupplier", "writeOff"])) {
    const restock = readQuantity(values[`restock_${lineId}`]);
    const toSupplier = readQuantity(values[`toSupplier_${lineId}`]);
    const writeOff = readQuantity(values[`writeOff_${lineId}`]);
    if (restock === null) fieldErrors[`restock_${lineId}`] = "invalidNumber";
    if (toSupplier === null) fieldErrors[`toSupplier_${lineId}`] = "invalidNumber";
    if (writeOff === null) fieldErrors[`writeOff_${lineId}`] = "invalidNumber";
    if (restock === null || toSupplier === null || writeOff === null) continue;

    const bin = (values[`bin_${lineId}`] ?? "").trim();
    if (bin.length > 80) {
      fieldErrors[`bin_${lineId}`] = "maxLength:80";
      continue;
    }
    if (restock > 0 && !bin) {
      fieldErrors[`bin_${lineId}`] = "required";
      continue;
    }
    decisions.push({ lineId, restock, toSupplier, writeOff, restockBinCode: restock > 0 ? bin : null });
  }
  const notes = (values.notes ?? "").trim();
  if (notes.length > 500) fieldErrors.notes = "maxLength:500";
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };

  try {
    await decideRma(actor, id, decisions, notes || null);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=rmaCompleted`);
}
