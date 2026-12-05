"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentActor, domainErrorCode, errorQuery } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { DomainError, type Actor } from "@/lib/domain";
import { replayDeadLetters, replayDelivery } from "@/lib/integration/admin";
import { isEventType } from "@/lib/integration/catalog";
import { isUuid } from "@/lib/validation";

import { deliveryWhere, REPLAY_ALL_CAP, SEARCH_MAX, type DeliveryFilter } from "./queries";

const DELIVERIES = "/integrations/deliveries";
const DEAD_LETTER = "/integrations/dead-letter";

/** The dead-letter filter a form carried along (hidden fields); every value is validated again here. */
function readFilter(formData: FormData): DeliveryFilter {
  const endpoint = String(formData.get("endpoint") ?? "");
  const event = String(formData.get("event") ?? "");
  const q = String(formData.get("q") ?? "").trim().slice(0, SEARCH_MAX);
  return {
    status: "DEAD",
    endpointId: isUuid(endpoint) ? endpoint : undefined,
    eventType: isEventType(event) ? event : undefined,
    q: q || undefined,
  };
}

/** The dead-letter list with the same filter and one extra query part (the notice or the error). */
function deadLetterHref(filter: DeliveryFilter, outcome: string): string {
  const search = new URLSearchParams();
  if (filter.q) search.set("q", filter.q);
  if (filter.endpointId) search.set("endpoint", filter.endpointId);
  if (filter.eventType) search.set("event", filter.eventType);
  const query = search.toString();
  return `${DEAD_LETTER}?${query ? `${query}&` : ""}${outcome}`;
}

/** Replay one dead delivery, from the detail page (`from=detail`) or from the dead-letter list. */
export async function replayDeliveryAction(formData: FormData): Promise<void> {
  const actor = await currentActor("integrations.monitor");
  const id = String(formData.get("id") ?? "");
  const filter = readFilter(formData);
  if (!isUuid(id)) redirect(DEAD_LETTER);

  let failure: string | null = null;
  try {
    await replayDelivery(actor, id);
  } catch (error) {
    failure = errorQuery(domainErrorCode(error));
  }
  revalidatePath(DEAD_LETTER);
  revalidatePath(DELIVERIES);

  const outcome = failure ?? "notice=hubReplayed";
  redirect(formData.get("from") === "detail" ? `${DELIVERIES}/${id}?${outcome}` : deadLetterHref(filter, outcome));
}

/**
 * Replay the dead letters that match the filter of the list, oldest first, up to the cap. With nothing but an endpoint
 * (or no filter at all) the admin service does it in one call; the event type and the search text it cannot take, so
 * those go one delivery at a time through the same single-delivery replay.
 */
async function replayMatching(actor: Actor, filter: DeliveryFilter): Promise<number> {
  if (!filter.eventType && !filter.q) return replayDeadLetters(actor, filter.endpointId, REPLAY_ALL_CAP); // the service applies the actor's warehouses itself

  const dead = await getDb().webhookDelivery.findMany({
    where: deliveryWhere(filter, actor.allWarehouses ? undefined : actor.warehouseIds),
    orderBy: { deadLetteredAt: "asc" },
    take: REPLAY_ALL_CAP,
    select: { id: true },
  });
  let queued = 0;
  for (const { id } of dead) {
    try {
      await replayDelivery(actor, id);
      queued++;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  return queued;
}

export async function replayAllAction(formData: FormData): Promise<void> {
  const actor = await currentActor("integrations.monitor");
  const filter = readFilter(formData);

  let outcome: string;
  try {
    const queued = await replayMatching(actor, filter);
    outcome = queued > 0 ? `notice=hubReplayedAll&n=${queued}` : "notice=hubNothingToReplay";
  } catch (error) {
    outcome = errorQuery(domainErrorCode(error));
  }
  revalidatePath(DEAD_LETTER);
  revalidatePath(DELIVERIES);
  redirect(deadLetterHref(filter, outcome));
}
