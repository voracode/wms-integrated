import type { Prisma } from "@/generated/prisma/client";

import type { Tx } from "./db";

export interface OutboxEventInput {
  aggregateType: string;
  aggregateId: string;
  /** Dotted event name consumers subscribe to, e.g. "grn.created". */
  eventType: string;
  payload: Prisma.InputJsonValue;
  warehouseId?: string | null;
  /** Unit whose endpoints receive the event; omitted = the unit of `warehouseId` (filled by the database). */
  businessUnitId?: string | null;
  /** Business reference (PO / order number) to correlate events across systems. */
  correlationId?: string | null;
  /**
   * Deterministic key, unique per business occurrence (e.g. `grn.created:<id>`).
   * A second insert with the same key is rejected instead of producing a duplicate event.
   */
  dedupeKey?: string;
  eventVersion?: number;
}

/**
 * Transactional outbox: write the event in the SAME transaction as the business
 * change. If the transaction rolls back, the event never existed; if it commits,
 * the Integration Hub worker (Phase 6) is guaranteed to deliver it at least once.
 * Never publish to a queue or call a webhook directly from business code.
 */
export async function enqueueEvent(tx: Tx, event: OutboxEventInput): Promise<string> {
  const row = await tx.outboxEvent.create({
    data: {
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      eventVersion: event.eventVersion ?? 1,
      payload: event.payload,
      warehouseId: event.warehouseId ?? null,
      businessUnitId: event.businessUnitId ?? null,
      correlationId: event.correlationId ?? null,
      dedupeKey: event.dedupeKey ?? null,
    },
    select: { id: true },
  });
  return row.id;
}
