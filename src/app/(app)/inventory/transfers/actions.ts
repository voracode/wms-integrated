"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { MAX_PO_LINES } from "@/lib/inbound/po-limits";
import {
  approveTransfer, approveTransferRequest, cancelTransfer, closeTransferShort, createReturnTransfer, createTransfer, createTransferRequest, decideTransferClaim,
  receiveTransfer, receiveTransferIntoGrn, requestTransfer, shipTransfer, type CreateReturnInput,
  type TransferReceiptInput,
} from "@/lib/inventory/transfers";
import { getSession, hasWarehouseAccess } from "@/lib/rbac/guards";
import { checkbox, isUuid, optionalText, uuid } from "@/lib/validation";

const LIST = "/inventory/transfers";

// ── create ───────────────────────────────────────────────────────────────────

const headerSchema = z.object({ fromWarehouseId: uuid, toWarehouseId: uuid, notes: optionalText(1000), submit: checkbox });

/** line_skuId_0 / line_qty_0 … rows from the transfer form; empty rows are ignored. */
function parseLines(values: Record<string, string>): { lines: { skuId: string; qty: number }[]; invalid: boolean } {
  const rows = new Map<number, { skuId: string; qty: string; pending: boolean }>();
  for (const [key, value] of Object.entries(values)) {
    const match = /^line_(skuId|qty|pending)_(\d{1,4})$/.exec(key);
    if (!match) continue;
    const index = Number(match[2]);
    if (index >= MAX_PO_LINES) return { lines: [], invalid: true };
    const row = rows.get(index) ?? { skuId: "", qty: "", pending: false };
    if (match[1] === "skuId") row.skuId = value.trim();
    else if (match[1] === "pending") row.pending = value === "1";
    else row.qty = value.trim().replace(",", ".");
    rows.set(index, row);
  }
  const lines: { skuId: string; qty: number }[] = [];
  let invalid = false;
  for (const index of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(index)!;
    // Text typed in the SKU box but never chosen from the list is a mistake to report, not a row to drop.
    if (row.pending) {
      invalid = true;
      continue;
    }
    if (!row.skuId && !row.qty) continue;
    if (!isUuid(row.skuId) || !/^\d{1,10}(\.\d{1,3})?$/.test(row.qty) || Number(row.qty) <= 0) invalid = true;
    else lines.push({ skuId: row.skuId, qty: Number(row.qty) });
  }
  return { lines, invalid };
}

export async function createTransferAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.transfer.manage");
  const values = formValues(formData);
  const parsed = parseForm(headerSchema, values);
  if (!parsed.ok) return parsed.state;

  const { lines, invalid } = parseLines(values);
  if (invalid) return formError(values, "poLineInvalid", { lines: "invalidValue" });
  if (lines.length === 0) return formError(values, "transferNeedsLines", { lines: "required" });

  let id: string;
  try {
    id = (await createTransfer(actor, { ...parsed.data, lines })).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

// ── requests from the receiving unit ─────────────────────────────────────────

const requestSchema = z.object({ fromWarehouseId: uuid, toWarehouseId: uuid, notes: optionalText(1000) });

export async function createTransferRequestAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.transfer.manage");
  const values = formValues(formData);
  const parsed = parseForm(requestSchema, values);
  if (!parsed.ok) return parsed.state;
  const { lines, invalid } = parseLines(values);
  if (invalid) return formError(values, "poLineInvalid", { lines: "invalidValue" });
  if (lines.length === 0) return formError(values, "transferNeedsLines", { lines: "required" });

  let id: string;
  try {
    id = (await createTransferRequest(actor, { ...parsed.data, lines })).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=transferRequestSent`);
}

/** The sender maps every requested SKU (map_<requestLineId> = its own SKU code) and approves. */
export async function approveTransferRequestAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.count.approve");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");
  const mapping = Object.entries(values)
    .filter(([key]) => key.startsWith("map_") && isUuid(key.slice(4)))
    .map(([key, value]) => ({ requestLineId: key.slice(4), skuCode: value.slice(0, 40) }));
  const empty = mapping.filter((m) => !m.skuCode.trim());
  if (empty.length > 0) return { status: "error", fieldErrors: Object.fromEntries(empty.map((m) => [`map_${m.requestLineId}`, "required"])), values };

  try {
    await approveTransferRequest(actor, id, mapping);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=transferApproved`);
}

export async function receiveTransferIntoGrnAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.receive");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  let grnId: string;
  try {
    grnId = (await receiveTransferIntoGrn(actor, id)).grnId;
  } catch (error) {
    redirect(`${LIST}/${id}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath("/inbound/receiving");
  redirect(`/inbound/receiving/${grnId}?notice=transferArrived`);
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

export async function requestTransferAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.transfer.manage");
  await transition(formData, (id) => requestTransfer(actor, id), "transferRequested");
}

export async function approveTransferAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.approve");
  await transition(formData, (id) => approveTransfer(actor, id), "transferApproved");
}

export async function cancelTransferAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.transfer.manage");
  await transition(formData, (id) => cancelTransfer(actor, id), "transferCancelled");
}

export async function shipTransferAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.transfer.manage");
  await transition(formData, (id) => shipTransfer(actor, id), "transferShipped");
}

// ── receive ──────────────────────────────────────────────────────────────────

export async function receiveTransferAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.transfer.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");

  // Fields arrive as qty_<lineId> and bin_<lineId>; a blank quantity means "nothing arrived for this line yet".
  const receipts: TransferReceiptInput[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const key of Object.keys(values)) {
    if (!key.startsWith("qty_")) continue;
    const lineId = key.slice(4);
    const raw = (values[key] ?? "").trim().replace(",", ".");
    if (raw === "" || Number(raw) === 0) continue;
    if (!isUuid(lineId) || !/^\d{1,10}(\.\d{1,3})?$/.test(raw)) {
      fieldErrors[key] = "invalidNumber";
      continue;
    }
    const binCode = (values[`bin_${lineId}`] ?? "").trim();
    if (!binCode) {
      fieldErrors[`bin_${lineId}`] = "required";
      continue;
    }
    receipts.push({ lineId, qty: Number(raw), binCode });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };
  if (receipts.length === 0) return formError(values, "nothingToReceive");

  try {
    await receiveTransfer(actor, id, receipts);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=transferReceived`);
}

// ── SKU search for the line editor ───────────────────────────────────────────

export interface TransferSkuSuggestion {
  id: string;
  code: string;
  name: string;
  /** Sellable units in the source warehouse right now. */
  available: string;
}

export async function searchSkusForTransferAction(text: string, fromWarehouseId: string): Promise<TransferSkuSuggestion[]> {
  await currentActor("inventory.transfer.manage");
  const session = await getSession();
  const query = String(text ?? "").trim().slice(0, 64);
  if (!session || query.length < 2 || !isUuid(fromWarehouseId) || !hasWarehouseAccess(session.user, fromWarehouseId)) return [];

  const db = getDb();
  const like = { contains: query, mode: "insensitive" as const };
  const skus = await db.sku.findMany({
    // Only SKUs of the source warehouse's unit can be moved from it.
    where: { status: "ACTIVE", trackingType: { not: "SERIAL" }, businessUnit: { warehouses: { some: { id: fromWarehouseId } } }, OR: [{ code: like }, { name: like }, { barcodes: { some: { barcode: { contains: query } } } }] },
    orderBy: { code: "asc" },
    take: 8,
    select: { id: true, code: true, name: true },
  });
  const stock = await db.stockBalance.groupBy({
    by: ["skuId"],
    where: { warehouseId: fromWarehouseId, status: "AVAILABLE", skuId: { in: skus.map((s) => s.id) } },
    _sum: { qtyOnHand: true, qtyAllocated: true },
  });
  return skus.map((s) => {
    const sums = stock.find((r) => r.skuId === s.id)?._sum;
    const available = sums?.qtyOnHand ? sums.qtyOnHand.sub(sums.qtyAllocated ?? 0).toString() : "0";
    return { ...s, available };
  });
}


// ── shortages, claims and returns ────────────────────────────────────────────

/** The receiver declares the rest of a transfer missing and closes it (a claim for the sender between units). */
export async function closeTransferShortAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.transfer.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");
  const notes = (values.notes ?? "").trim().slice(0, 1000) || null;
  let result: Awaited<ReturnType<typeof closeTransferShort>>;
  try {
    result = await closeTransferShort(actor, id, notes);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=${result.status === "OPEN" ? "transferClaimRaised" : "transferClosedShort"}`);
}

/** The sender accepts (bears the loss) or rejects (the receiver bears it) a claim. Plain form: decision = accept | reject. */
export async function decideClaimAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.approve");
  const id = String(formData.get("id") ?? "");
  const claimId = String(formData.get("claimId") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!isUuid(id) || !isUuid(claimId) || (decision !== "accept" && decision !== "reject")) redirect(LIST);
  const notes = String(formData.get("notes") ?? "").trim().slice(0, 1000) || null;
  try {
    await decideTransferClaim(actor, claimId, decision === "accept", notes);
  } catch (error) {
    redirect(`${LIST}/${id}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=${decision === "accept" ? "claimAccepted" : "claimRejected"}`);
}

const CONDITIONS = ["AVAILABLE", "DAMAGED", "QUARANTINE"] as const;

/** Return goods of an inter-unit transfer to the seller: qty_<lineId> and cond_<lineId> per line. */
export async function createReturnTransferAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.transfer.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");

  const lines: CreateReturnInput["lines"] = [];
  const fieldErrors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(values)) {
    if (!key.startsWith("qty_")) continue;
    const lineId = key.slice(4);
    const text = raw.trim().replace(",", ".");
    if (!text) continue;
    const condition = values[`cond_${lineId}`] ?? "AVAILABLE";
    if (!isUuid(lineId) || !/^\d{1,10}(\.\d{1,3})?$/.test(text) || !(CONDITIONS as readonly string[]).includes(condition)) {
      fieldErrors[key] = "invalidNumber";
      continue;
    }
    if (Number(text) > 0) lines.push({ lineId, qty: Number(text), stockStatus: condition as (typeof CONDITIONS)[number] });
  }
  if (Object.keys(fieldErrors).length > 0) return { status: "error", fieldErrors, values };
  if (lines.length === 0) return formError(values, "transferNeedsLines");

  let created: { id: string };
  try {
    created = await createReturnTransfer(actor, id, { notes: (values.notes ?? "").trim().slice(0, 1000) || null, lines });
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${created.id}?notice=returnCreated`);
}