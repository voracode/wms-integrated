"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainFormState } from "@/lib/actions/actor";
import { audit, pick, snapshot } from "@/lib/actions/context";
import { parseListingText, upsertListings } from "@/lib/master-data/listings";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { assertPermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { resolveTargetUnit, visibleUnitIds } from "@/lib/unit-context";
import { checkbox, code, isUuid, num, oneOf, text } from "@/lib/validation";

import { CHANNEL_FULFILMENTS, CHANNEL_TYPES } from "./channel-types";

const LIST = "/master-data/channels";
const AUDITED = ["code", "name", "type", "fulfilment", "atpSharePercent", "slaHours", "isActive"] as const;

/** Two decimals, the precision of the column (Decimal 5,2). */
const roundTo2 = (value: number): number => Math.round(value * 100) / 100;

const channelSchema = z.object({
  code: code(30),
  name: text(120),
  type: oneOf(CHANNEL_TYPES),
  // Optional: the field is disabled (so not sent) for users who may not set it; see `fulfilmentFor`.
  fulfilment: oneOf(CHANNEL_FULFILMENTS).optional(),
  atpSharePercent: num({ min: 0, max: 100 }).transform(roundTo2),
  slaHours: num({ int: true, min: 1, max: 8760 }),
  isActive: checkbox,
});

/**
 * The fulfilment a channel gets. It decides the journals of its orders (cost of goods sold, or inventory in transit to
 * the unit's own shop) and whether costs go out on `replenishment.shipped`, so only finance managers set it; for anyone
 * else what the request sends is ignored and the channel keeps what it had (a new channel sells to customers).
 */
function fulfilmentFor(session: { user: { role?: string | null } }, sent: (typeof CHANNEL_FULFILMENTS)[number] | undefined, current: (typeof CHANNEL_FULFILMENTS)[number]) {
  return can(session.user.role, "finance.manage") && sent ? sent : current;
}

export async function createChannelAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(channelSchema, values);
  if (!parsed.ok) return parsed.state;

  // A channel sells the stock of one unit: the one chosen on the form (group mode) or the selected unit.
  let businessUnitId: string;
  try {
    businessUnitId = await resolveTargetUnit(values.businessUnitId || null);
  } catch (error) {
    if (error instanceof DomainError) return formError(values, error.code, { businessUnitId: "invalidValue" });
    throw error;
  }

  let id: string;
  try {
    id = await getDb().$transaction(async (tx) => {
      const created = await tx.salesChannel.create({ data: { ...parsed.data, fulfilment: fulfilmentFor(session, parsed.data.fulfilment, "CUSTOMER"), businessUnitId } });
      await audit(tx, session, { action: "channel.create", entityType: "SalesChannel", entityId: created.id, after: snapshot(pick(created, AUDITED)) });
      return created.id;
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { code: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateChannelAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  // The code is the channel's identity in orders, listings and the REST API: it is fixed at creation, so it is not
  // even read here. Whatever a hand-made request sends for it is ignored, whether or not the channel has orders.
  const parsed = parseForm(channelSchema.omit({ code: true }), values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  const existing = isUuid(id) ? await db.salesChannel.findFirst({ where: { id, businessUnitId: { in: await visibleUnitIds() } } }) : null;
  if (!existing) return formError(values, "notFound");

  await db.$transaction(async (tx) => {
    const updated = await tx.salesChannel.update({ where: { id }, data: { ...parsed.data, fulfilment: fulfilmentFor(session, parsed.data.fulfilment, existing.fulfilment) } });
    await audit(tx, session, {
      action: "channel.update",
      entityType: "SalesChannel",
      entityId: id,
      before: snapshot(pick(existing, AUDITED)),
      after: snapshot(pick(updated, AUDITED)),
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}


/** Most characters of pasted listing text (about 5,000 rows). */
const MAX_LISTING_TEXT = 900_000;

/** Paste of "external SKU, our SKU code[, listing id[, active]]" rows: all imported, or none. */
export async function importListingsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("masterdata.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  if (!isUuid(id)) return formError(values, "notFound");
  const text = values.listings ?? "";
  if (text.length > MAX_LISTING_TEXT) return formError(values, "listingsTooMany", { listings: "tooLarge" }, { n: 5000 });
  const channel = await getDb().salesChannel.findUnique({ where: { id }, select: { businessUnitId: true } });
  if (!channel || !(await visibleUnitIds()).includes(channel.businessUnitId)) return formError(values, "notFound");

  let result: Awaited<ReturnType<typeof upsertListings>>;
  try {
    result = await upsertListings(actor, id, parseListingText(text), "UI");
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(`/master-data/channels/${id}`);
  redirect(`/master-data/channels/${id}?notice=listingsImported&n=${result.created + result.updated}&skipped=${result.unchanged}`);
}