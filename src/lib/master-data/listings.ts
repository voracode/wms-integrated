import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

/**
 * Channel listings in bulk: which of a unit's SKUs a sales channel sells, under which identifier of the channel
 * (externalSku, e.g. a storefront's variant id). Orders and stock feeds of the channel speak in that identifier.
 *
 * An import is all-or-nothing: every row is checked first and the first problem is reported with its row number, so a
 * file is either taken whole or not at all. A row for a SKU that is already listed updates its listing.
 */

export const MAX_LISTING_ROWS = 5000;
const EXTERNAL = /^[^\u0000-\u001f\u007f]{1,100}$/;

export interface ListingRow {
  externalSku: string;
  skuCode: string;
  externalListingId?: string | null;
  /** Left out = active. */
  active?: boolean;
  /** Line of the pasted text, so an error names the line the user sees (otherwise the row's position). */
  line?: number;
}

export interface ListingImportResult {
  created: number;
  updated: number;
  unchanged: number;
}

/**
 * Rows from pasted text: one listing per line, `externalSku, skuCode[, externalListingId][, active]`, separated by
 * commas or tabs (a block copied from a spreadsheet). A first line naming the columns is skipped. Quotes around a
 * value are dropped.
 */
export function parseListingText(text: string): ListingRow[] {
  const lines = text.split(/\r?\n/).map((line, at) => ({ line: line.trim(), at: at + 1 })).filter(({ line }) => line.length > 0);
  const rows: ListingRow[] = [];
  for (const [index, { line, at }] of lines.entries()) {
    const cells = splitLine(line);
    if (index === 0 && /^external/i.test(cells[0] ?? "")) continue;
    const active = (cells[3] ?? "").toLowerCase();
    rows.push({
      externalSku: cells[0] ?? "",
      skuCode: cells[1] ?? "",
      externalListingId: cells[2] || null,
      active: active === "" ? undefined : !["0", "false", "no", "n", "inactive"].includes(active),
      line: at,
    });
  }
  return rows;
}

function splitLine(line: string): string[] {
  const separator = line.includes("\t") ? "\t" : ",";
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === separator && !quoted) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Create or update the listings of one channel. `via` says who asks: a user (who must see the channel's unit) or an
 * API key (already checked by the caller against its unit and channels).
 */
export async function upsertListings(actor: Actor, channelId: string, rows: ListingRow[], via: "UI" | "API"): Promise<ListingImportResult> {
  if (via === "UI") requireCan(actor, "masterdata.manage");
  if (rows.length === 0) throw new DomainError("listingsEmpty");
  if (rows.length > MAX_LISTING_ROWS) throw new DomainError("listingsTooMany", { n: MAX_LISTING_ROWS });

  return getDb().$transaction(async (tx) => {
    // One import per channel at a time: two at once could both claim the same external id.
    await tx.$queryRaw`SELECT 1 FROM sales_channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const channel = await tx.salesChannel.findUnique({ where: { id: channelId }, select: { id: true, code: true, businessUnitId: true } });
    if (!channel) throw new DomainError("notFound");
    if (via === "UI" && !actor.allBusinessUnits && !(actor.businessUnitIds ?? []).includes(channel.businessUnitId)) throw new DomainError("forbidden");

    // Check every row before writing anything.
    const seenExternal = new Set<string>();
    const seenSku = new Set<string>();
    const cleaned = rows.map((row, index) => {
      const n = row.line ?? index + 1;
      const externalSku = row.externalSku.trim();
      const skuCode = row.skuCode.trim();
      const externalListingId = row.externalListingId?.trim() || null;
      if (!EXTERNAL.test(externalSku) || !skuCode || skuCode.length > 64 || (externalListingId !== null && !EXTERNAL.test(externalListingId))) {
        throw new DomainError("listingRowInvalid", { n });
      }
      if (seenExternal.has(externalSku)) throw new DomainError("listingDuplicateRow", { n, sku: externalSku });
      if (seenSku.has(skuCode)) throw new DomainError("listingDuplicateRow", { n, sku: skuCode });
      seenExternal.add(externalSku);
      seenSku.add(skuCode);
      return { n, externalSku, skuCode, externalListingId, active: row.active ?? true };
    });

    const skus = await tx.sku.findMany({ where: { businessUnitId: channel.businessUnitId, code: { in: [...seenSku] } }, select: { id: true, code: true } });
    const skuByCode = new Map(skus.map((s) => [s.code, s.id]));
    const existing = await tx.channelListing.findMany({ where: { salesChannelId: channel.id }, select: { id: true, skuId: true, externalSku: true, externalListingId: true, isActive: true } });
    const bySku = new Map(existing.map((l) => [l.skuId, l]));
    const byExternal = new Map(existing.map((l) => [l.externalSku, l]));

    const plan = cleaned.map((row) => {
      const skuId = skuByCode.get(row.skuCode);
      if (!skuId) throw new DomainError("listingSkuUnknown", { n: row.n, sku: row.skuCode });
      const holder = byExternal.get(row.externalSku);
      // The external id already names another SKU of this channel, and that SKU is not re-pointed by this file.
      if (holder && holder.skuId !== skuId && !cleaned.some((other) => skuByCode.get(other.skuCode) === holder.skuId && other.externalSku !== row.externalSku)) {
        throw new DomainError("listingExternalTaken", { n: row.n, sku: row.externalSku });
      }
      return { ...row, skuId, current: bySku.get(skuId) };
    });

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    // Re-pointed external ids first move out of the way (a temporary value), so swaps inside one file work.
    for (const row of plan) {
      if (row.current && row.current.externalSku !== row.externalSku) {
        await tx.channelListing.update({ where: { id: row.current.id }, data: { externalSku: `~moving~${row.current.id}` } });
      }
    }
    for (const row of plan) {
      const current = row.current;
      if (!current) {
        await tx.channelListing.create({ data: { salesChannelId: channel.id, skuId: row.skuId, externalSku: row.externalSku, externalListingId: row.externalListingId, isActive: row.active } });
        created++;
      } else if (current.externalSku !== row.externalSku || current.externalListingId !== row.externalListingId || current.isActive !== row.active) {
        await tx.channelListing.update({ where: { id: current.id }, data: { externalSku: row.externalSku, externalListingId: row.externalListingId, isActive: row.active } });
        updated++;
      } else {
        unchanged++;
      }
    }

    await auditAs(tx, actor, {
      action: "channel.listings.import", entityType: "SalesChannel", entityId: channel.id,
      after: { channel: channel.code, rows: rows.length, created, updated, unchanged, via },
    });
    return { created, updated, unchanged };
  });
}
