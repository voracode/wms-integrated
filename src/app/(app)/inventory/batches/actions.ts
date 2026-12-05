"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { setBatchStatus } from "@/lib/inventory/batches";
import { isUuid } from "@/lib/validation";

const LIST = "/inventory/batches";

async function change(formData: FormData, status: "AVAILABLE" | "BLOCKED", notice: string): Promise<never> {
  const actor = await currentActor("inventory.batches.manage");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);

  try {
    await setBatchStatus(actor, id, status);
  } catch (error) {
    redirect(`${LIST}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(`${LIST}?notice=${notice}`);
}

export async function holdBatchAction(formData: FormData): Promise<void> {
  await change(formData, "BLOCKED", "batchHeld");
}

export async function releaseBatchAction(formData: FormData): Promise<void> {
  await change(formData, "AVAILABLE", "batchReleased");
}
