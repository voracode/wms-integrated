"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { applyAbcClassification } from "@/lib/analytics/abc";
import { parsePeriod } from "@/lib/analytics/period";

const PAGE = "/analytics/abc";

const text = (value: FormDataEntryValue | null): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * Store the analysis on the SKUs. The window comes from the hidden fields (re-read with the same rules as the page, so a
 * hand-made value cannot widen it); the class is catalog-wide, so the library computes it from every active warehouse and
 * refuses callers who do not see them all.
 */
export async function saveAbcClassificationAction(formData: FormData): Promise<void> {
  const actor = await currentActor("masterdata.manage");
  const period = parsePeriod({ from: text(formData.get("from")), to: text(formData.get("to")) });
  const back = `${PAGE}?from=${period.fromKey}&to=${period.toKey}`;

  let updated = 0;
  try {
    updated = (await applyAbcClassification(actor, period)).updated;
  } catch (error) {
    redirect(`${back}&${errorQuery(domainErrorCode(error))}`);
  }

  revalidatePath(PAGE);
  revalidatePath("/master-data/skus");
  redirect(`${back}&notice=abcSaved&n=${updated}`);
}
