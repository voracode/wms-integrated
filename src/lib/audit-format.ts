/**
 * Pure helpers of the audit viewer: what a filter may contain, what may be shown of a stored value, how a row becomes
 * a CSV line, and the opaque paging cursor. No database, so everything here is unit-tested.
 */

import { parsePeriod, presetPeriod, type Period } from "./analytics/period";

export const AUDIT_SOURCES = ["UI", "API", "INTEGRATION", "SYSTEM"] as const;
export type AuditSourceFilter = (typeof AUDIT_SOURCES)[number];

export interface AuditFilters {
  period: Period;
  /** Case-insensitive start of the dotted action, e.g. "sku." or "stock_count.approve". */
  action?: string;
  entityType?: string;
  entityId?: string;
  /** Part of the actor's email. */
  user?: string;
  source?: AuditSourceFilter;
  warehouseId?: string;
}

export const AUDIT_DEFAULT_DAYS = 7;
export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_EXPORT_LIMIT = 10_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTION = /^[A-Za-z0-9_.:-]{1,80}$/;
const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? "") : (value ?? "")).trim();

/** Query-string filters → validated filters. Anything malformed is dropped rather than passed to the database. */
export function parseAuditFilters(raw: Record<string, string | string[] | undefined>, now: Date = new Date()): AuditFilters {
  const hasWindow = Boolean(first(raw.from) || first(raw.to));
  const period = hasWindow ? parsePeriod({ from: first(raw.from) || undefined, to: first(raw.to) || undefined }, now) : presetPeriod(AUDIT_DEFAULT_DAYS, now);
  const action = first(raw.action);
  const entityType = first(raw.entityType);
  const entityId = first(raw.entityId);
  const user = first(raw.user).slice(0, 120);
  const source = first(raw.source);
  const warehouseId = first(raw.warehouse);
  return {
    period,
    ...(ACTION.test(action) ? { action } : {}),
    ...(/^[A-Za-z][A-Za-z0-9]{0,60}$/.test(entityType) ? { entityType } : {}),
    ...(entityId && entityId.length <= 80 && /^[A-Za-z0-9_.:-]+$/.test(entityId) ? { entityId } : {}),
    ...(user ? { user } : {}),
    ...((AUDIT_SOURCES as readonly string[]).includes(source) ? { source: source as AuditSourceFilter } : {}),
    ...(UUID.test(warehouseId) ? { warehouseId } : {}),
  };
}

/** The same filters as a query string (for links to the next page and to the CSV export). */
export function auditQuery(filters: AuditFilters, extra: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  search.set("from", filters.period.fromKey);
  search.set("to", filters.period.toKey);
  for (const [key, value] of [["action", filters.action], ["entityType", filters.entityType], ["entityId", filters.entityId], ["user", filters.user], ["source", filters.source], ["warehouse", filters.warehouseId]] as const) {
    if (value) search.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) if (value) search.set(key, value);
  return search.toString();
}

// ── what may be shown ────────────────────────────────────────────────────────

const SECRET_KEY = /passw(or)?d|passphrase|pwd|secret|token|hash|authoriz|api[_-]?key|signing|credential|cookie|private|otp|salt|bearer|jwt|session|encryption/i;
/** Keys that contain a secret-looking word but hold no secret (flags, times, ids). */
const HARMLESS_KEY = /^(mustChangePassword|passwordChangedAt|passwordReset|apiKeyId|hasPassword)$/;
export const REDACTED = "[redacted]";
const MAX_DEPTH = 8;

/** A URL without what can carry a credential: user:password@ and the query string (which may hold a token). */
function scrubUrl(text: string): string {
  if (!/^https?:\/\//i.test(text)) return text;
  try {
    const url = new URL(text);
    const hadQuery = url.search !== "";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return hadQuery ? `${url.toString()}?…` : url.toString();
  } catch {
    return text;
  }
}

/**
 * Stored before/after/metadata documents for display and export: the value of any key that looks like a credential is
 * replaced, whatever its depth, and a URL loses its userinfo and query string. (The audit writers never store secrets;
 * this is the second lock on the door.) Nothing else in a string is altered.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubUrl(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, v]) => [key, SECRET_KEY.test(key) && !HARMLESS_KEY.test(key) ? REDACTED : redact(v, depth + 1)]));
}

// ── CSV ──────────────────────────────────────────────────────────────────────

/**
 * One CSV field. A value that a spreadsheet would run as a formula (starts with = + - @ tab or CR) gets a leading
 * apostrophe, and fields containing a separator, quote or line break are quoted.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "string" ? value : value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvLine = (cells: readonly unknown[]): string => cells.map(csvCell).join(",");

// ── paging cursor ────────────────────────────────────────────────────────────

/** Opaque cursor of "the row after this one" in (occurredAt desc, id desc) order. */
export function encodeAuditCursor(occurredAt: Date, id: string): string {
  return Buffer.from(`${occurredAt.toISOString()}|${id}`).toString("base64url");
}

export function decodeAuditCursor(cursor: string | undefined): { occurredAt: Date; id: string } | null {
  if (!cursor || cursor.length > 200) return null;
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const occurredAt = iso ? new Date(iso) : null;
  return occurredAt && !Number.isNaN(occurredAt.getTime()) && id && UUID.test(id) ? { occurredAt, id } : null;
}
