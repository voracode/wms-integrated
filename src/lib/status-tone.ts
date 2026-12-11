import type en from "../../messages/en.json";

export type StatusKey = keyof typeof en.status;
export type Tone = "neutral" | "progress" | "info" | "success" | "warning" | "danger";

const GROUPS: Record<Tone, readonly StatusKey[]> = {
  // Waiting for a person or a decision — draws the eye without alarming.
  warning: [
    "EXPECTED", "PENDING", "QC_PENDING", "PUTAWAY_PENDING", "PENDING_QC", "PENDING_APPROVAL", "REQUESTED",
    "RMA_PENDING", "PARTIALLY_RECEIVED", "PARTIALLY_ALLOCATED", "BACKORDER", "RECOUNT_REQUIRED",
    "QUARANTINE", "QC_QUARANTINE", "QC_MIXED", "ON_HOLD", "RETRYING", "SHORT_PICKED", "RETURNED", "MAINTENANCE",
  ],
  // Someone is working on it right now.
  progress: [
    "IN_PROGRESS", "RECEIVING", "PICKING", "PACKING", "PROCESSING", "IN_FLIGHT", "ASSIGNED", "PUTAWAY",
    "ALLOCATED", "PICKED", "RELEASED", "COUNTED", "INSPECTED", "QC_COMPLETED", "RETURN_TO_SUPPLIER",
  ],
  // Moving through the outside world.
  info: [
    "IN_TRANSIT", "SHIPPED", "HANDED_OVER", "OUT_FOR_DELIVERY", "MANIFESTED", "LABEL_CREATED", "LABELED",
    "SENT_TO_ERP", "AUTHORIZED",
  ],
  // Finished well.
  success: [
    "RECEIVED", "COMPLETED", "QC_PASSED", "APPROVED", "VERIFIED", "DELIVERED", "PACKED", "POSTED",
    "SUCCEEDED", "PUBLISHED", "AVAILABLE", "ACTIVE", "IN_STOCK", "RESTOCK", "ACCEPTED",
  ],
  // Needs action or has failed.
  danger: [
    "REJECTED", "FAILED", "DEAD", "DAMAGED", "QC_DAMAGED", "EXPIRED", "BLOCKED", "FAILED_DELIVERY", "WRITE_OFF", "SCRAPPED",
  ],
  // Inert or ended.
  neutral: ["DRAFT", "CLOSED", "CANCELLED", "OPEN", "INACTIVE", "DISCONTINUED"],
};

const TONE_BY_STATUS = new Map<string, Tone>(
  (Object.entries(GROUPS) as [Tone, readonly StatusKey[]][]).flatMap(([tone, keys]) => keys.map((key) => [key, tone] as const)),
);

export const isStatusKey = (value: string): value is StatusKey => TONE_BY_STATUS.has(value);

/** Colour family for a status badge. Unknown values render neutral. */
export const statusTone = (status: string): Tone => TONE_BY_STATUS.get(status) ?? "neutral";

/** Tailwind classes per tone. Text colours are chosen for AA contrast on their tinted background. */
export const TONE_CLASSES: Record<Tone, string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  progress: "border-brand-teal/40 bg-accent text-accent-foreground",
  info: "border-info/30 bg-info/10 text-info",
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/35 bg-warning/10 text-warning",
  danger: "border-destructive/35 bg-destructive/10 text-destructive",
};

/** Used by tests: every status key must belong to exactly one tone group. */
export const STATUS_KEYS_IN_GROUPS: readonly StatusKey[] = Object.values(GROUPS).flat();
