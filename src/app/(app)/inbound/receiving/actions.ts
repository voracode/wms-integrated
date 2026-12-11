"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, type FormState } from "@/lib/form-state";
import { recordQc, type QcLineResult } from "@/lib/inbound/qc";
import {
  cancelGoodsReceipt,
  completeReceiving,
  removeReceiptSerial,
  scanReceive,
  setReceiptLineQty,
  startGoodsReceipt,
  type ScanOutcome,
} from "@/lib/inbound/receiving";
import { isUuid, optionalDateOnly } from "@/lib/validation";

const QUEUE = "/inbound/receiving";

// ── starting ─────────────────────────────────────────────────────────────────

export async function startReceivingAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.receive");
  const poId = String(formData.get("purchaseOrderId") ?? "");
  const back = String(formData.get("from") ?? "") === "po" ? `/inbound/purchase-orders/${poId}` : QUEUE;
  if (!isUuid(poId)) redirect(QUEUE);

  let grnId: string;
  try {
    grnId = (await startGoodsReceipt(actor, poId)).id;
  } catch (error) {
    redirect(`${back}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(QUEUE);
  redirect(`${QUEUE}/${grnId}`);
}

/** Handheld flow: scan or type the PO number printed on the paperwork. */
export async function openReceivingByNumberAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.receive");
  const number = String(formData.get("poNumber") ?? "").trim().slice(0, 40);
  if (!number) redirect(QUEUE);

  const po = await getDb().purchaseOrder.findFirst({
    where: {
      OR: [{ poNumber: { equals: number, mode: "insensitive" } }, { externalId: { equals: number, mode: "insensitive" } }],
      ...(actor.allWarehouses ? {} : { warehouseId: { in: [...actor.warehouseIds] } }),
    },
    select: { id: true },
  });
  if (!po) redirect(`${QUEUE}?error=poNotFound`);

  let grnId: string;
  try {
    grnId = (await startGoodsReceipt(actor, po.id)).id;
  } catch (error) {
    redirect(`${QUEUE}?${errorQuery(domainErrorCode(error))}`);
  }
  redirect(`${QUEUE}/${grnId}`);
}

// ── counting (called from the scanner screen) ────────────────────────────────

const scanSchema = z.object({
  grnId: z.uuid(),
  code: z.string().trim().min(1).max(80),
  multiplier: z.number().positive().max(100_000).optional(),
  serialNo: z.string().trim().max(80).optional(),
  batch: z
    .object({
      batchNo: z.string().trim().min(1).max(60),
      expiryDate: z.string().trim(),
      manufactureDate: z.string().trim(),
      supplierLot: z.string().trim().max(60),
    })
    .optional(),
});

export type ScanInputFromClient = z.input<typeof scanSchema>;

export async function scanReceiveAction(input: ScanInputFromClient): Promise<ActionResult<ScanOutcome>> {
  const actor = await currentActor("inbound.receive");
  const parsed = scanSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidQuantity", params: {} };
  const { batch, ...rest } = parsed.data;

  return toResult(async () => {
    let batchInput;
    if (batch) {
      const expiry = optionalDateOnly.safeParse(batch.expiryDate);
      const manufacture = optionalDateOnly.safeParse(batch.manufactureDate);
      if (!expiry.success || !manufacture.success) throw new DomainError("invalidDate");
      batchInput = { batchNo: batch.batchNo, expiryDate: expiry.data, manufactureDate: manufacture.data, supplierLot: batch.supplierLot || null };
    }
    return scanReceive(actor, { ...rest, batch: batchInput });
  });
}

export async function setReceiptLineQtyAction(grnId: string, lineId: string, qty: number): Promise<ActionResult> {
  const actor = await currentActor("inbound.receive");
  if (!isUuid(grnId) || !isUuid(lineId)) return { ok: false, error: "notFound", params: {} };
  return toResult(() => setReceiptLineQty(actor, grnId, lineId, qty).then(() => undefined));
}

export async function removeReceiptSerialAction(grnId: string, serialId: string): Promise<ActionResult> {
  const actor = await currentActor("inbound.receive");
  if (!isUuid(grnId) || !isUuid(serialId)) return { ok: false, error: "notFound", params: {} };
  return toResult(() => removeReceiptSerial(actor, grnId, serialId).then(() => undefined));
}

// ── finishing or abandoning ──────────────────────────────────────────────────

export async function completeReceivingAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.receive");
  const grnId = String(formData.get("grnId") ?? "");
  if (!isUuid(grnId)) redirect(QUEUE);
  const page = `${QUEUE}/${grnId}`;

  try {
    await completeReceiving(actor, grnId);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(QUEUE);
  revalidatePath("/inbound/purchase-orders");
  redirect(`${page}?notice=receiptPosted`);
}

export async function cancelReceiptAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.receive");
  const grnId = String(formData.get("grnId") ?? "");
  if (!isUuid(grnId)) redirect(QUEUE);

  try {
    await cancelGoodsReceipt(actor, grnId);
  } catch (error) {
    redirect(`${QUEUE}/${grnId}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(QUEUE);
  redirect(`${QUEUE}?notice=receiptCancelled`);
}

// ── QC ───────────────────────────────────────────────────────────────────────

export async function recordQcAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inbound.qc");
  const values = formValues(formData);
  const grnId = values.grnId ?? "";
  if (!isUuid(grnId)) return formError(values, "notFound");

  // Fields arrive as damaged_<lineId>, quarantined_<lineId> and notes_<lineId> (the notes box is always present,
  // so it identifies the lines). What passed is derived on the server.
  const lineIds = [...new Set(Object.keys(values).flatMap((key) => (key.startsWith("notes_") ? [key.slice(6)] : [])))].filter(isUuid);
  /** "", "5", "0,25" → a number with at most 3 decimals; anything else → null. */
  const quantity = (key: string): number | null => {
    const raw = (values[key] ?? "").trim().replace(",", ".");
    if (raw === "") return 0;
    if (!/^\d{1,10}(\.\d{1,3})?$/.test(raw)) return null;
    return Number(raw);
  };

  const results: QcLineResult[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const id of lineIds) {
    const damaged = quantity(`damaged_${id}`);
    const quarantined = quantity(`quarantined_${id}`);
    if (damaged === null) fieldErrors[`damaged_${id}`] = "invalidNumber";
    if (quarantined === null) fieldErrors[`quarantined_${id}`] = "invalidNumber";
    if (damaged !== null && quarantined !== null) {
      results.push({ lineId: id, damaged, quarantined, notes: (values[`notes_${id}`] ?? "").slice(0, 500) });
    }
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };

  try {
    await recordQc(actor, grnId, results);
  } catch (error) {
    return domainFormState(values, error);
  }

  revalidatePath(QUEUE);
  redirect(`${QUEUE}/${grnId}?notice=qcRecorded`);
}
