"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { addUnlistedCountLine, approveCount, cancelCount, createCount, rejectCount, requestRecount, saveCountLine, submitCount } from "@/lib/inventory/counts";
import { checkbox, isUuid, oneOf, optionalDateOnly, optionalText, uuid } from "@/lib/validation";

const LIST = "/inventory/cycle-counts";
const TYPES = ["CYCLE", "FULL", "SPOT"] as const;

// ── create ───────────────────────────────────────────────────────────────────

const createSchema = z.object({
  warehouseId: uuid,
  type: oneOf(TYPES),
  zoneId: z.string().trim().transform((v) => (v === "" ? null : v)).pipe(z.union([z.null(), uuid])),
  isBlind: checkbox,
  scheduledFor: optionalDateOnly,
  notes: optionalText(1000),
  bins: z.string().max(4000).default(""),
});

export async function createCountAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inventory.count.manage");
  const values = formValues(formData);
  const parsed = parseForm(createSchema, values);
  if (!parsed.ok) return parsed.state;

  const { bins, ...rest } = parsed.data;
  const binCodes = [...new Set(bins.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 200);
  if (rest.type === "SPOT" && binCodes.length === 0) return formError(values, "countNeedsBins", { bins: "required" });

  let id: string;
  try {
    id = (await createCount(actor, { ...rest, binCodes })).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=countCreated`);
}

// ── counting (called from the entry screen) ──────────────────────────────────

const lineSchema = z.object({ countId: z.uuid(), lineId: z.uuid(), qty: z.number().min(0).max(1_000_000_000) });

export async function saveCountLineAction(input: { countId: string; lineId: string; qty: number }): Promise<ActionResult> {
  const actor = await currentActor("inventory.count.perform");
  const parsed = lineSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidQuantity", params: {} };
  return toResult(() => saveCountLine(actor, parsed.data).then(() => undefined));
}

const unlistedSchema = z.object({
  countId: z.uuid(),
  binCode: z.string().trim().min(1).max(80),
  skuCode: z.string().trim().min(1).max(80),
  batchNo: z.string().trim().max(60),
  qty: z.number().positive().max(1_000_000_000),
});

export async function addUnlistedLineAction(input: z.input<typeof unlistedSchema>): Promise<ActionResult> {
  const actor = await currentActor("inventory.count.perform");
  const parsed = unlistedSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidQuantity", params: {} };
  const { batchNo, ...rest } = parsed.data;
  return toResult(() => addUnlistedCountLine(actor, { ...rest, batchNo: batchNo || null }).then(() => undefined));
}

// ── transitions ──────────────────────────────────────────────────────────────

async function transition(formData: FormData, run: (id: string) => Promise<unknown>, notice: string, to: "page" | "list" = "page"): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;
  try {
    await run(id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${to === "list" ? LIST : page}?notice=${notice}`);
}

export async function submitCountAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.perform");
  await transition(formData, (id) => submitCount(actor, id), "countSubmitted");
}

export async function approveCountAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.approve");
  await transition(formData, (id) => approveCount(actor, id), "countApproved");
}

export async function cancelCountAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.manage");
  await transition(formData, (id) => cancelCount(actor, id), "countCancelled", "list");
}

export async function rejectCountAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.approve");
  const reason = String(formData.get("reason") ?? "");
  await transition(formData, (id) => rejectCount(actor, id, reason), "countRejected");
}

export async function requestRecountAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.count.approve");
  const lineIds = [...new Set(formData.getAll("ids").filter((v): v is string => typeof v === "string" && isUuid(v)))].slice(0, 5000);
  await transition(formData, (id) => requestRecount(actor, id, lineIds), "countRecount");
}
