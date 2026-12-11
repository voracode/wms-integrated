import { Prisma } from "@/generated/prisma/client";

import type { Tx } from "../db";

/**
 * Inter-unit reconciliation: what each business unit sold to each other one, and how much of it has arrived.
 *
 *   sold      the transfer price of everything shipped (the seller's intercompany sales and receivable)
 *   received  the value booked by the buyer so far (the buyer's inventory and intercompany payable)
 *   cost      what the goods cost the seller; sold - cost is the group's internal margin
 *
 * sold - received is still on the road: the seller has booked it, the buyer has not. Once every transfer has arrived the
 * seller's receivable from a unit equals that unit's payable to the seller.
 */

export interface InterUnitPair {
  fromUnitId: string;
  toUnitId: string;
  transfers: number;
  sold: Prisma.Decimal;
  received: Prisma.Decimal;
  cost: Prisma.Decimal;
  inTransit: Prisma.Decimal;
  margin: Prisma.Decimal;
}

interface Row {
  from_id: string;
  to_id: string;
  transfers: number;
  sold: Prisma.Decimal | null;
  received: Prisma.Decimal | null;
  cost: Prisma.Decimal | null;
}

/** Shipped inter-unit transfers in which one of `unitIds` is the seller or the buyer, summed by seller and buyer. */
export async function interUnitPairs(db: Pick<Tx, "$queryRaw">, unitIds: string[], period: { from?: Date; to?: Date } = {}): Promise<InterUnitPair[]> {
  if (unitIds.length === 0) return [];
  const from = period.from ?? new Date(0);
  const to = period.to ?? new Date("9999-12-31T00:00:00Z");
  const rows = await db.$queryRaw<Row[]>`
    SELECT t."fromBusinessUnitId"::text AS from_id, t."toBusinessUnitId"::text AS to_id, count(*)::int AS transfers,
           sum(l.value) AS sold, sum(COALESCE(j.total, 0)) AS received, sum(COALESCE(c.cost, 0)) AS cost
    FROM "stock_transfers" t
    LEFT JOIN (SELECT "transferId", sum("lineValue") AS value FROM "stock_transfer_lines" GROUP BY 1) l ON l."transferId" = t."id"
    LEFT JOIN (SELECT "referenceId", sum("totalAmount") AS total FROM "journal_entries"
               WHERE "type" = 'INTER_UNIT_PURCHASE' GROUP BY 1) j ON j."referenceId" = t."id"
    LEFT JOIN (SELECT "referenceId", -sum("valueChange") AS cost FROM "stock_ledger"
               WHERE "referenceType" = 'STOCK_TRANSFER' AND "movementType" = 'TRANSFER_OUT' GROUP BY 1) c ON c."referenceId" = t."id"
    WHERE t."kind" = 'INTER_UNIT' AND t."returnOfId" IS NULL AND t."shippedAt" IS NOT NULL
      AND t."shippedAt" >= ${from} AND t."shippedAt" < ${to}
      AND (t."fromBusinessUnitId" = ANY(${unitIds}::uuid[]) OR t."toBusinessUnitId" = ANY(${unitIds}::uuid[]))
    GROUP BY 1, 2
    ORDER BY 1, 2`;
  return rows.map((row) => {
    const sold = new Prisma.Decimal(row.sold ?? 0).toDecimalPlaces(2);
    const received = new Prisma.Decimal(row.received ?? 0).toDecimalPlaces(2);
    const cost = new Prisma.Decimal(row.cost ?? 0).toDecimalPlaces(2);
    return { fromUnitId: row.from_id, toUnitId: row.to_id, transfers: row.transfers, sold, received, cost, inTransit: sold.sub(received), margin: sold.sub(cost) };
  });
}
