"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { approveRequisition, cancelRequisition, draftRequisitions } from "@/lib/inventory/requisitions";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { isUuid } from "@/lib/validation";

const PAGE = "/inventory/replenishment";

export async function draftRequisitionsAction(): Promise<void> {
  const actor = await currentActor("inventory.replenishment.approve");
  const scope = await getWarehouseScope();
  if (!scope.current) redirect(`${PAGE}?${errorQuery({ code: "warehouseRequired" })}`);
  let drafted: { requisitions: number; lines: number };
  try {
    drafted = await draftRequisitions(scope.current.id, actor);
  } catch (error) {
    redirect(`${PAGE}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(PAGE);
  redirect(`${PAGE}?notice=${drafted.requisitions > 0 ? "requisitionsDrafted" : "requisitionsNothingToDraft"}&n=${drafted.requisitions}`);
}

async function transition(formData: FormData, run: (id: string) => Promise<unknown>, notice: string): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(PAGE);
  try {
    await run(id);
  } catch (error) {
    redirect(`${PAGE}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(PAGE);
  redirect(`${PAGE}?notice=${notice}`);
}

export async function approveRequisitionAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.replenishment.approve");
  await transition(formData, (id) => approveRequisition(actor, id), "requisitionApproved");
}

export async function cancelRequisitionAction(formData: FormData): Promise<void> {
  const actor = await currentActor("inventory.replenishment.approve");
  await transition(formData, (id) => cancelRequisition(actor, id), "requisitionCancelled");
}
