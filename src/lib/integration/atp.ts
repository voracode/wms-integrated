import { Prisma } from "@/generated/prisma/client";

import { getDb } from "../db";
import { enqueueEvent } from "../outbox";

import { availableToPromise, type AtpRow } from "./api/services";
import type { ApiPrincipal } from "./api/auth";

/**
 * Tells the sales channels when what they may sell changes (`stock.atp_changed`).
 *
 * For every active channel that lists SKUs, the available-to-promise quantity of each listing is compared with the
 * quantity last announced (`channel_listings.lastPushedQty`); listings that differ are announced in batches of 100 in one
 * event per batch, and remembered in the same transaction as the event, so a change is announced exactly once and a
 * crash in between announces it again instead of losing it. Marketplaces subscribe to the event or poll GET /api/v1/stock.
 */

const BATCH = 100;
/** The hub itself reads the ATP like an unrestricted key of the channel's business unit would. */
const internalPrincipal = (channel: { businessUnitId: string; businessUnit: { code: string } }): ApiPrincipal => ({
  keyId: "internal", name: "atp-publisher", system: "MARKETPLACE", businessUnitId: channel.businessUnitId, businessUnitCode: channel.businessUnit.code, scopes: [], channels: [], rateLimitPerMinute: 0,
});

export async function publishAtpChanges(): Promise<{ channels: number; changes: number }> {
  const db = getDb();
  const channels = await db.salesChannel.findMany({ where: { isActive: true, listings: { some: { isActive: true } } }, select: { id: true, code: true, businessUnitId: true, businessUnit: { select: { code: true } } } });
  let changes = 0;

  for (const channel of channels) {
    const listings = await db.channelListing.findMany({ where: { salesChannelId: channel.id, isActive: true }, select: { id: true, externalSku: true, lastPushedQty: true } });
    const known = new Map(listings.map((l) => [l.externalSku, l]));

    const changed: { listingId: string; row: AtpRow; previous: Prisma.Decimal | null }[] = [];
    let cursor: string | undefined;
    do {
      const page = await availableToPromise({ principal: internalPrincipal(channel), channelCode: channel.code, cursor, limit: 500 });
      for (const row of page.items) {
        const listing = row.externalSku ? known.get(row.externalSku) : undefined;
        if (!listing) continue;
        const now = new Prisma.Decimal(row.atp);
        if (listing.lastPushedQty === null || !listing.lastPushedQty.equals(now)) changed.push({ listingId: listing.id, row, previous: listing.lastPushedQty });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    for (let i = 0; i < changed.length; i += BATCH) {
      const batch = changed.slice(i, i + BATCH);
      const at = new Date();
      const announced = await db.$transaction(async (tx) => {
        // Remember first, compare-and-set: another worker that read the same old quantity at the same moment loses
        // here (its update matches no row), so every change is announced by exactly one of them.
        const won: typeof batch = [];
        for (const c of batch) {
          const claimed = await tx.channelListing.updateMany({
            where: { id: c.listingId, lastPushedQty: c.previous === null ? null : c.previous },
            data: { lastPushedQty: new Prisma.Decimal(c.row.atp), lastPushedAt: at },
          });
          if (claimed.count === 1) won.push(c);
        }
        if (won.length === 0) return 0;
        await enqueueEvent(tx, {
          aggregateType: "SalesChannel", aggregateId: channel.id, eventType: "stock.atp_changed", dedupeKey: `stock.atp_changed:${channel.id}:${at.getTime()}:${i}`,
          correlationId: channel.code, businessUnitId: channel.businessUnitId,
          payload: { channel: channel.code, at: at.toISOString(), changes: won.map((c) => ({ sku: c.row.sku, externalSku: c.row.externalSku, atp: c.row.atp, previous: c.previous?.toString() ?? null })) },
        });
        return won.length;
      });
      changes += announced;
    }
  }
  return { channels: channels.length, changes };
}
