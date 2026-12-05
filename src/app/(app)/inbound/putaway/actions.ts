"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, errorQuery, toResult, type ActionResult } from "@/lib/actions/actor";
import { completePutawayTask, startPutawayTask } from "@/lib/inbound/putaway";
import { isUuid } from "@/lib/validation";

const LIST = "/inbound/putaway";

/** Claim a task and open it (from the list). */
export async function startPutawayAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inbound.putaway");
  const taskId = String(formData.get("taskId") ?? "");
  if (!isUuid(taskId)) redirect(LIST);

  try {
    await startPutawayTask(actor, taskId);
  } catch (error) {
    redirect(`${LIST}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${taskId}`);
}

const completeSchema = z.object({
  taskId: z.uuid(),
  binCode: z.string().trim().min(1).max(60),
  itemCode: z.string().trim().max(80).optional(),
});

export type CompletePutawayInputFromClient = z.input<typeof completeSchema>;

export interface PutawayDone {
  binCode: string;
  overridden: boolean;
  grnCompleted: boolean;
}

/** Called from the scanner screen once the item and the bin have been scanned. */
export async function completePutawayAction(input: CompletePutawayInputFromClient): Promise<ActionResult<PutawayDone>> {
  const actor = await currentActor("inbound.putaway");
  const parsed = completeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "binNotFound", params: {} };

  // No revalidatePath here: it would re-render this task page as "completed" and unmount the
  // scanner before it can show its confirmation. The list pages are dynamic and always fresh.
  return toResult(() => completePutawayTask(actor, parsed.data));
}
