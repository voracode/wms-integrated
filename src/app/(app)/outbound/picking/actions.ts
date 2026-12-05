"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { cancelWave, claimNextTask, confirmPick, createWave, releaseWave, startTask, WAVE_LIMITS } from "@/lib/outbound/picking";
import { isUuid, oneOf, optionalText, uuid } from "@/lib/validation";
import { getWarehouseScope } from "@/lib/warehouse-context";

const LIST = "/outbound/picking";
const STRATEGIES = ["SINGLE_ORDER", "BATCH", "WAVE"] as const;

// ── picker: start ────────────────────────────────────────────────────────────

/** "Start picking": hand the picker the next task on the route (their own unfinished one first) and open it. */
export async function startPickingAction(): Promise<void> {
  const actor = await currentActor("outbound.pick");
  const scope = await getWarehouseScope();

  let taskId: string | null = null;
  try {
    for (const warehouseId of scope.ids) {
      taskId = (await claimNextTask(actor, warehouseId))?.taskId ?? null;
      if (taskId) break;
    }
  } catch (error) {
    redirect(`${LIST}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(taskId ? `${LIST}/task/${taskId}` : `${LIST}?notice=noPickTasks`);
}

/** Take (or take over) one specific task from the wave screen or the task screen, then open it. */
export async function startTaskAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.pick");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/task/${id}`;

  try {
    await startTask(actor, id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(page);
}

// ── picker: confirm a pick (called from the handheld screen) ─────────────────

const confirmSchema = z.object({
  taskId: z.uuid(),
  binCode: z.string().trim().min(1).max(80),
  itemCode: z.string().trim().min(1).max(80),
  qty: z.number().min(0).max(1_000_000),
  serialNos: z.array(z.string().trim().min(1).max(80)).max(2000).optional(),
});

export type ConfirmPickFromClient = z.input<typeof confirmSchema>;

export interface PickConfirmed {
  /** Units that were not found at the shelf (0 = a full pick). */
  short: number;
  orderStatus: string;
  /** The next task on the picker's route, or null when there is nothing left. */
  nextTaskId: string | null;
}

/**
 * Both scans and the quantity are verified by the domain service. On success the next task is claimed in the same call,
 * so the screen can move straight on. No revalidatePath: it would re-render this task as "completed" and unmount the
 * screen before it can show its confirmation.
 */
export async function confirmPickAction(input: ConfirmPickFromClient): Promise<ActionResult<PickConfirmed>> {
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidQuantity", params: {} };

  return toResult(async () => {
    const actor = await currentActor("outbound.pick");
    const task = await getDb().pickTask.findUnique({ where: { id: parsed.data.taskId }, select: { warehouseId: true } });
    if (!task) throw new DomainError("notFound");

    const result = await confirmPick(actor, parsed.data);
    let nextTaskId: string | null = null;
    try {
      nextTaskId = (await claimNextTask(actor, task.warehouseId))?.taskId ?? null;
    } catch (error) {
      // The pick is already booked; failing to find the next task must not report it as failed.
      if (!(error instanceof DomainError)) throw error;
    }
    return { short: result.short, orderStatus: result.orderStatus, nextTaskId };
  });
}

// ── planner: waves ───────────────────────────────────────────────────────────

const waveSchema = z.object({ warehouseId: uuid, strategy: oneOf(STRATEGIES), notes: optionalText(500) });

export async function createWaveAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("outbound.manage");
  const values = formValues(formData);
  const parsed = parseForm(waveSchema, values);
  if (!parsed.ok) return parsed.state;

  const orderIds = [...new Set(formData.getAll("orderIds").filter((v): v is string => typeof v === "string" && isUuid(v)))];
  const limit = WAVE_LIMITS[parsed.data.strategy];
  // The service takes any number of explicitly chosen orders; a strategy's limit is a screen rule enforced here.
  if (orderIds.length > limit) return formError(values, "waveTooManyOrders", undefined, { max: limit });

  let id: string;
  try {
    id = (await createWave(actor, { ...parsed.data, orderIds: orderIds.length > 0 ? orderIds : undefined })).id;
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/waves/${id}?notice=waveCreated`);
}

async function waveTransition(formData: FormData, run: (id: string) => Promise<void>, notice: string): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/waves/${id}`;
  try {
    await run(id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath(page);
  redirect(`${page}?notice=${notice}`);
}

export async function releaseWaveAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  await waveTransition(formData, (id) => releaseWave(actor, id), "waveReleased");
}

export async function cancelWaveAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  await waveTransition(formData, (id) => cancelWave(actor, id), "waveCancelled");
}
