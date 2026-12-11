import type { getTranslations } from "next-intl/server";

import { API_SCOPES, EVENT_TYPES, type ApiScope, type EventType } from "@/lib/integration/catalog";

import type { PickerGroup } from "./checklist-picker";

/**
 * How the closed catalogs of the hub (`catalog.ts`) are presented: grouped, and each entry described in the user's
 * language. The `Record<…>` types make this file stop compiling when a scope or an event is added to the catalog
 * without a message; an entry that no group lists still appears, under "Other".
 */

type Translator = Awaited<ReturnType<typeof getTranslations<"hubAdmin">>>;

const SCOPE_MESSAGE = {
  "skus:write": "skusWrite",
  "purchase-orders:write": "purchaseOrdersWrite",
  "requisitions:read": "requisitionsRead",
  "requisitions:write": "requisitionsWrite",
  "receipts:read": "receiptsRead",
  "journals:read": "journalsRead",
  "journals:write": "journalsWrite",
  "valuation:read": "valuationRead",
  "orders:read": "ordersRead",
  "orders:write": "ordersWrite",
  "stock:read": "stockRead",
  "shipments:read": "shipmentsRead",
  "shipments:write": "shipmentsWrite",
  "tracking:write": "trackingWrite",
  "listings:write": "listingsWrite",
} as const satisfies Record<ApiScope, string>;

const SCOPE_GROUPS = [
  { group: "erp", scopes: ["skus:write", "purchase-orders:write", "requisitions:read", "requisitions:write", "receipts:read"] },
  { group: "accounting", scopes: ["journals:read", "journals:write", "valuation:read"] },
  { group: "sales", scopes: ["orders:read", "orders:write", "stock:read", "listings:write"] },
  { group: "shipping", scopes: ["shipments:read", "shipments:write", "tracking:write"] },
] as const satisfies readonly { group: "erp" | "accounting" | "sales" | "shipping"; scopes: readonly ApiScope[] }[];

const EVENT_MESSAGE = {
  "grn.created": "grnCreated",
  "grn.qc_completed": "grnQcCompleted",
  "grn.completed": "grnCompleted",
  "order.received": "orderReceived",
  "order.cancelled": "orderCancelled",
  "order.short_closed": "orderShortClosed",
  "order.shipped": "orderShipped",
  "replenishment.shipped": "replenishmentShipped",
  "pick.short": "pickShort",
  "shipment.created": "shipmentCreated",
  "transfer.shipped": "transferShipped",
  "transfer.received": "transferReceived",
  "inventory.count_approved": "inventoryCountApproved",
  "journal.created": "journalCreated",
  "settlement.recorded": "settlementRecorded",
  "claim.raised": "claimRaised",
  "claim.decided": "claimDecided",
  "period.closed": "periodClosed",
  "period.reopened": "periodReopened",
  "rma.authorized": "rmaAuthorized",
  "rma.rejected": "rmaRejected",
  "rma.cancelled": "rmaCancelled",
  "rma.received": "rmaReceived",
  "rma.completed": "rmaCompleted",
  "requisition.approved": "requisitionApproved",
  "stock.atp_changed": "stockAtpChanged",
  "integration.ping": "integrationPing",
} as const satisfies Record<EventType, string>;

const EVENT_GROUPS = [
  { group: "inbound", events: ["grn.created", "grn.qc_completed", "grn.completed", "requisition.approved"] },
  { group: "outbound", events: ["order.received", "order.cancelled", "order.short_closed", "order.shipped", "replenishment.shipped", "pick.short", "shipment.created"] },
  { group: "inventory", events: ["transfer.shipped", "transfer.received", "claim.raised", "claim.decided", "inventory.count_approved", "stock.atp_changed"] },
  { group: "returns", events: ["rma.authorized", "rma.rejected", "rma.cancelled", "rma.received", "rma.completed"] },
  { group: "accounting", events: ["journal.created", "settlement.recorded", "period.closed", "period.reopened"] },
  { group: "system", events: ["integration.ping"] },
] as const satisfies readonly { group: "inbound" | "outbound" | "inventory" | "returns" | "accounting" | "system"; events: readonly EventType[] }[];

/** Scopes by group, each with its translated description. The label stays the technical scope name. */
export function scopeGroups(t: Translator): PickerGroup[] {
  const item = (scope: ApiScope) => ({ value: scope, label: scope, hint: t(`scopes.${SCOPE_MESSAGE[scope]}`) });
  const groups: PickerGroup[] = SCOPE_GROUPS.map(({ group, scopes }) => ({ title: t(`scopeGroups.${group}`), items: scopes.map(item) }));
  const listed = new Set<string>(SCOPE_GROUPS.flatMap((entry) => entry.scopes));
  const rest = API_SCOPES.filter((scope) => !listed.has(scope));
  return rest.length > 0 ? [...groups, { title: t("catalogOther"), items: rest.map(item) }] : groups;
}

/** Events by group, each with its translated description. */
export function eventGroups(t: Translator): PickerGroup[] {
  const item = (event: EventType) => ({ value: event, label: event, hint: t(`events.${EVENT_MESSAGE[event]}`) });
  const groups: PickerGroup[] = EVENT_GROUPS.map(({ group, events }) => ({ title: t(`eventGroups.${group}`), items: events.map(item) }));
  const listed = new Set<string>(EVENT_GROUPS.flatMap((entry) => entry.events));
  const rest = EVENT_TYPES.filter((event) => !listed.has(event));
  return rest.length > 0 ? [...groups, { title: t("catalogOther"), items: rest.map(item) }] : groups;
}
