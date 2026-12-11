"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { cancelShipment, createShipment } from "@/lib/outbound/shipping";
import { isUuid } from "@/lib/validation";

const LIST = "/outbound/shipping";

/** Make the shipment and its AWB for a packed order, then open the label for printing. */
export async function createShipmentAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.ship");
  const orderId = String(formData.get("orderId") ?? "");
  const courierId = String(formData.get("courierId") ?? "");
  const serviceLevel = String(formData.get("serviceLevel") ?? "").trim().slice(0, 40);
  if (!isUuid(orderId)) redirect(LIST);
  if (!isUuid(courierId)) redirect(`${LIST}?error=courierRequired`);

  let shipmentId: string;
  try {
    shipmentId = (await createShipment(actor, { orderId, courierId, serviceLevel: serviceLevel || null })).id;
  } catch (error) {
    redirect(`${LIST}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath("/outbound/orders");
  redirect(`${LIST}/${shipmentId}/label?notice=shipmentCreated`);
}

/** Withdraw a label that is not on a manifest yet; the order goes back to "packed". */
export async function cancelShipmentAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.ship");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);

  try {
    await cancelShipment(actor, id);
  } catch (error) {
    redirect(`${LIST}/${id}/label?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath("/outbound/orders");
  redirect(`${LIST}?notice=shipmentCancelled`);
}
