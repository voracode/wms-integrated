import { isEventType, type EventType } from "@/lib/integration/catalog";
import type { SortDirection } from "@/lib/list-params";
import { isUuid } from "@/lib/validation";
import { DeliveryStatus, IntegrationSystem, type Prisma } from "@/generated/prisma/client";

/** How many dead letters one "replay all" may queue (the admin service caps it at 500 on its own). */
export const REPLAY_ALL_CAP = 100;

/** The text of the search box is trimmed to this length by the list helpers; the actions apply the same cap. */
export const SEARCH_MAX = 100;

export const DELIVERY_STATUSES: readonly DeliveryStatus[] = Object.values(DeliveryStatus);
export const SYSTEMS: readonly IntegrationSystem[] = Object.values(IntegrationSystem);

export interface DeliveryFilter {
  status?: DeliveryStatus;
  endpointId?: string;
  eventType?: EventType;
  system?: IntegrationSystem;
  q?: string;
}

/** Turn the raw (free text) filter values of the URL into validated ones; anything unknown is ignored. */
export function parseDeliveryFilter(filters: Record<string, string>, q: string): DeliveryFilter {
  const status = filters.status ?? "";
  const endpoint = filters.endpoint ?? "";
  const event = filters.event ?? "";
  const system = filters.system ?? "";
  return {
    status: (DELIVERY_STATUSES as readonly string[]).includes(status) ? (status as DeliveryStatus) : undefined,
    endpointId: isUuid(endpoint) ? endpoint : undefined,
    eventType: isEventType(event) ? event : undefined,
    system: (SYSTEMS as readonly string[]).includes(system) ? (system as IntegrationSystem) : undefined,
    q: q ? q.slice(0, SEARCH_MAX) : undefined,
  };
}

/**
 * The WHERE clause of a filter. The search text finds an event by its id, the delivery by its id, or any event whose
 * correlation id (an order or receipt number) or record id contains the text.
 */
export function deliveryWhere(filter: DeliveryFilter, scopeIds?: readonly string[]): Prisma.WebhookDeliveryWhereInput {
  const like = filter.q ? { contains: filter.q, mode: "insensitive" as const } : undefined;
  return {
    AND: [
      // An event of a warehouse is visible to people of that warehouse; events of no warehouse (tests, master data) to all.
      ...(scopeIds ? [{ outboxEvent: { OR: [{ warehouseId: null }, { warehouseId: { in: [...scopeIds] } }] } }] : []),
      ...(filter.status ? [{ status: filter.status }] : []),
      ...(filter.endpointId ? [{ endpointId: filter.endpointId }] : []),
      ...(filter.system ? [{ endpoint: { system: filter.system } }] : []),
      ...(filter.eventType ? [{ outboxEvent: { eventType: filter.eventType } }] : []),
      ...(filter.q && like
        ? [
            {
              OR: [
                { outboxEvent: { correlationId: like } },
                { outboxEvent: { aggregateId: like } },
                ...(isUuid(filter.q) ? [{ id: filter.q }, { outboxEventId: filter.q }] : []),
              ],
            },
          ]
        : []),
    ],
  };
}

/** ORDER BY for the sortable columns of the delivery log (newest first as the tiebreak). */
export function deliveryOrder(sort: string, dir: SortDirection): Prisma.WebhookDeliveryOrderByWithRelationInput[] {
  const nullsLast = { sort: dir, nulls: "last" } as const;
  const newest: Prisma.WebhookDeliveryOrderByWithRelationInput = { createdAt: "desc" };
  switch (sort) {
    case "status":
      return [{ status: dir }, newest];
    case "eventType":
      return [{ outboxEvent: { eventType: dir } }, newest];
    case "endpoint":
      return [{ endpoint: { name: dir } }, newest];
    case "attemptCount":
      return [{ attemptCount: dir }, newest];
    case "lastHttpStatus":
      return [{ lastHttpStatus: nullsLast }, newest];
    case "nextAttemptAt":
      return [{ nextAttemptAt: nullsLast }, newest];
    default:
      return [{ createdAt: dir }, { id: dir }];
  }
}
