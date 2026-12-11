/**
 * What the Integration Hub offers to the outside world: the events the WMS publishes (webhooks) and the scopes an
 * API key can be granted (REST). Both are closed lists: an endpoint can only subscribe to events that exist and a key
 * can only carry scopes the API understands, so a typo can never silently create a subscription that never fires.
 */

/** Event type → what it announces. Payloads are documented in the README. */
export const EVENT_CATALOG = {
  "grn.created": "A goods receipt was started",
  "grn.qc_completed": "Quality control of a goods receipt finished",
  "grn.completed": "A goods receipt was put away and posted (GRNI journal booked)",
  "order.received": "A sales order was entered",
  "order.cancelled": "A sales order was cancelled",
  "order.short_closed": "A sales order was closed short (the unpicked remainder was cancelled)",
  "order.shipped": "An order was handed over to the courier (stock left the warehouse)",
  "replenishment.shipped": "A replenishment order for the unit's own shop left the warehouse, with the cost of each line",
  "pick.short": "A picker could not find all the units of a task",
  "shipment.created": "A shipping label was created (a TMS can book the carrier)",
  "transfer.shipped": "An inter-warehouse transfer left the source warehouse",
  "transfer.received": "Goods of a transfer arrived at the destination warehouse",
  "inventory.count_approved": "A cycle count was approved and its variances posted",
  "journal.created": "A journal entry is waiting to be posted by the accounting system",
  "settlement.recorded": "A payment or netting between two business units was recorded (each unit receives its side)",
  "claim.raised": "Goods of an inter-unit transfer were declared missing and a claim was raised",
  "claim.decided": "A claim for missing goods was accepted or rejected by the sending unit",
  "period.closed": "A business unit closed a month of its books",
  "period.reopened": "A business unit reopened its latest closed month",
  "rma.authorized": "A return was authorised",
  "rma.rejected": "A return was rejected",
  "rma.cancelled": "A return was cancelled",
  "rma.received": "Returned goods arrived",
  "rma.completed": "A return was inspected and its goods dispositioned",
  "requisition.approved": "A purchase requisition was approved and is ready for the ERP",
  "stock.atp_changed": "The available-to-promise quantity of a SKU changed for a sales channel",
  "integration.ping": "A test event sent from the Integration Hub",
} as const;

export type EventType = keyof typeof EVENT_CATALOG;
export const EVENT_TYPES = Object.keys(EVENT_CATALOG) as EventType[];

export const isEventType = (value: string): value is EventType => Object.hasOwn(EVENT_CATALOG, value);

/** Scope → what it allows. A key may hold any subset. */
export const SCOPE_CATALOG = {
  "skus:write": "Create and update SKUs (ERP master data)",
  "purchase-orders:write": "Create purchase orders",
  "requisitions:read": "Read purchase requisitions",
  "requisitions:write": "Acknowledge requisitions (store the ERP reference)",
  "receipts:read": "Read goods receipts",
  "journals:read": "Read journal entries",
  "journals:write": "Acknowledge journal entries (posted / failed)",
  "valuation:read": "Read inventory valuation",
  "orders:read": "Read sales orders",
  "orders:write": "Create and cancel sales orders",
  "stock:read": "Read available-to-promise stock",
  "shipments:read": "Read shipments and tracking",
  "shipments:write": "Record carrier booking details",
  "tracking:write": "Push tracking events",
  "listings:write": "Map channel identifiers to SKUs (channel listings)",
} as const;

export type ApiScope = keyof typeof SCOPE_CATALOG;
export const API_SCOPES = Object.keys(SCOPE_CATALOG) as ApiScope[];
export const isApiScope = (value: string): value is ApiScope => Object.hasOwn(SCOPE_CATALOG, value);

/** The wildcard subscription: every event type, including ones added later, except the explicit-only ones below. */
export const ALL_EVENTS = "*";

/**
 * Events that carry what not every system of a unit may see (the cost of goods, the unit's journals): an endpoint
 * receives them only when it names them, never through the wildcard, so a marketplace subscribed to everything is not
 * sent the unit's costs or books. An endpoint may hold the wildcard and name these as well.
 */
export const EXPLICIT_ONLY_EVENTS: ReadonlySet<string> = new Set<EventType>(["replenishment.shipped", "journal.created"]);

/** Whether an endpoint with these subscriptions receives this event type. */
export const subscribesTo = (subscribedEvents: readonly string[], eventType: string): boolean =>
  subscribedEvents.includes(eventType) || (subscribedEvents.includes(ALL_EVENTS) && !EXPLICIT_ONLY_EVENTS.has(eventType));
