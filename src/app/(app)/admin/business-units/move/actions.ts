"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor } from "@/lib/actions/actor";
import { applyUnitMove, type MoveKind } from "@/lib/admin/unit-moves";
import { DomainError } from "@/lib/domain";
import { isUuid } from "@/lib/validation";

const PAGE = "/admin/business-units/move";

export async function applyUnitMoveAction(formData: FormData): Promise<void> {
  const actor = await currentActor("settings.manage");
  const kind = String(formData.get("kind") ?? "") as MoveKind;
  const id = String(formData.get("id") ?? "");
  const to = String(formData.get("to") ?? "");
  if (!["warehouse", "sku", "supplier"].includes(kind) || !isUuid(id) || !isUuid(to)) redirect(PAGE);

  try {
    await applyUnitMove(actor, kind, id, to);
  } catch (error) {
    // Something changed between the plan and the click (new stock, an open document): show the fresh plan.
    const code = error instanceof DomainError ? error.code : "unitMoveBlocked";
    redirect(`${PAGE}?kind=${kind}&item=${id}&to=${to}&error=${code === "forbidden" ? "forbidden" : "unitMoveBlocked"}`);
  }
  // Lists, switchers and scopes everywhere show units.
  revalidatePath("/", "layout");
  redirect(`${PAGE}?kind=${kind}&notice=unitMoved`);
}
