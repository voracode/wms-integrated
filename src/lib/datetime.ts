/**
 * Date / time helpers for the WMS.
 *
 * Rules the whole application follows:
 *  1. Instants are stored and transported in UTC (PostgreSQL timestamp, ISO strings).
 *  2. Anything a human reads or types is Asia/Dili (UTC+9, no daylight saving).
 *  3. Calendar-only values (batch expiry, order date) are `@db.Date` columns, held in
 *     JS as a Date at 00:00:00Z, and must never be shifted by a zone conversion —
 *     use the `*DateOnly` helpers for them.
 *
 * Everything is built on Intl, so it is independent of the host machine's TZ
 * (the test-suite runs under America/Los_Angeles to prove it).
 */

import { resolveIntlLocale } from "@/i18n/config";

export const APP_TIMEZONE = "Asia/Dili";
export const APP_UTC_OFFSET_LABEL = "UTC+9";

export type DateInput = Date | string | number;

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

// ── basics ───────────────────────────────────────────────────────────────────

/** Coerce to a valid Date or throw — silent "Invalid Date" bugs are worse. */
export function toDate(input: DateInput): Date {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid date: ${String(input)}`);
  }
  return date;
}

/** ISO-8601 UTC string, e.g. for API payloads and outbox events. */
export function toIsoUtc(input: DateInput): string {
  return toDate(input).toISOString();
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

// ── zone arithmetic ──────────────────────────────────────────────────────────

export interface DiliParts {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
  hour: number; // 0–23
  minute: number;
  second: number;
}

/** Wall-clock components of an instant as seen in Dili. */
export function getDiliParts(input: DateInput): DiliParts {
  const parts = getFormatter("en-US", {
    timeZone: APP_TIMEZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(toDate(input));

  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);

  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/** How many ms Dili is ahead of UTC at the given instant (32 400 000 today). */
export function getDiliOffsetMs(instant: Date): number {
  const p = getDiliParts(instant);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const instantSeconds = Math.floor(instant.getTime() / MS_PER_SECOND) * MS_PER_SECOND;
  return wallAsUtc - instantSeconds;
}

export interface LocalDateTime {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  millisecond?: number;
}

/**
 * Convert a Dili wall-clock time to the UTC instant. Out-of-range days/months
 * roll over like Date.UTC does (day 32 → next month), which `addDiliDays` uses.
 */
export function diliLocalToUtc(local: LocalDateTime): Date {
  const wallAsUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour ?? 0,
    local.minute ?? 0,
    local.second ?? 0,
    local.millisecond ?? 0,
  );
  const firstOffset = getDiliOffsetMs(new Date(wallAsUtc));
  let utc = wallAsUtc - firstOffset;
  // Re-check at the candidate instant so the answer stays right even if the
  // zone ever regains a daylight-saving rule.
  const secondOffset = getDiliOffsetMs(new Date(utc));
  if (secondOffset !== firstOffset) utc = wallAsUtc - secondOffset;
  return new Date(utc);
}

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Parse what a user typed / a <input type="datetime-local"> produced
 * ("2026-12-05", "2026-12-05T14:30", "2026-12-05 14:30:15") as Dili time.
 * Throws on impossible dates such as 2026-02-31.
 */
export function parseDiliLocal(text: string): Date {
  const match = LOCAL_PATTERN.exec(text.trim());
  if (!match) throw new RangeError(`Expected YYYY-MM-DD[THH:mm[:ss]], got "${text}"`);

  const [, y, mo, d, h, mi, s] = match;
  const local: LocalDateTime = {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: h ? Number(h) : 0,
    minute: mi ? Number(mi) : 0,
    second: s ? Number(s) : 0,
  };

  const utc = diliLocalToUtc(local);
  const back = getDiliParts(utc);
  if (
    back.year !== local.year ||
    back.month !== local.month ||
    back.day !== local.day ||
    back.hour !== local.hour ||
    back.minute !== local.minute
  ) {
    throw new RangeError(`Not a real calendar date/time: "${text}"`);
  }
  return utc;
}

/** "YYYY-MM-DD" of the Dili calendar day the instant falls on. */
export function toDiliDateKey(input: DateInput): string {
  const p = getDiliParts(input);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** First instant (00:00:00.000 Dili) of the Dili day containing `input`. */
export function startOfDiliDay(input: DateInput): Date {
  const p = getDiliParts(input);
  return diliLocalToUtc({ year: p.year, month: p.month, day: p.day });
}

/** Last millisecond (23:59:59.999 Dili) of the Dili day containing `input`. */
export function endOfDiliDay(input: DateInput): Date {
  return new Date(addDiliDays(startOfDiliDay(input), 1).getTime() - 1);
}

/** Same Dili wall-clock time, `days` calendar days later (or earlier if negative). */
export function addDiliDays(input: DateInput, days: number): Date {
  const date = toDate(input);
  const p = getDiliParts(date);
  return diliLocalToUtc({
    year: p.year,
    month: p.month,
    day: p.day + days,
    hour: p.hour,
    minute: p.minute,
    second: p.second,
    millisecond: date.getUTCMilliseconds(),
  });
}

/**
 * UTC range for a Dili calendar day, for "WHERE createdAt >= from AND createdAt < to".
 * `to` is exclusive.
 */
export function diliDayRange(dateKey: string): { from: Date; to: Date } {
  const from = parseDiliLocal(dateKey);
  return { from, to: addDiliDays(from, 1) };
}

/** Add whole or fractional hours to an instant (elapsed time, not business hours). */
export function addHours(input: DateInput, hours: number): Date {
  return new Date(toDate(input).getTime() + hours * MS_PER_HOUR);
}

// ── display ──────────────────────────────────────────────────────────────────

export type DateStyle = "short" | "medium" | "long";

/**
 * Explicit options instead of Intl's `dateStyle`, because "medium" is purely numeric
 * in some locales (pt-PT: 05/12/2026). Operators read dates quickly and across
 * languages, so the month is always spelled out.
 */
const DATE_STYLE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  short: { day: "2-digit", month: "2-digit", year: "numeric" },
  medium: { day: "numeric", month: "short", year: "numeric" },
  long: { day: "numeric", month: "long", year: "numeric" },
};

function formatDateInZone(date: Date, locale: string, style: DateStyle, timeZone: string): string {
  const intlLocale = resolveIntlLocale(locale);
  const options: Intl.DateTimeFormatOptions = { timeZone, ...DATE_STYLE_OPTIONS[style] };
  const formatter = getFormatter(intlLocale, options);

  if (style !== "medium") return formatter.format(date);

  // Some locales (pt-PT) ignore month:"short" and still print digits. When that
  // happens, rebuild "5 dez. 2026" from the parts and the standalone month name.
  const parts = formatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  if (!/^\d+$/.test(pick("month"))) return formatter.format(date);

  const monthName = getFormatter(intlLocale, { timeZone, month: "short" }).format(date);
  return `${pick("day")} ${monthName} ${pick("year")}`;
}

/** "Dec 5, 2026" / "5 dez. 2026" — a date in Dili, month name in the user's language. */
export function formatDate(input: DateInput, locale: string = "en", style: DateStyle = "medium"): string {
  return formatDateInZone(toDate(input), locale, style, APP_TIMEZONE);
}

/** 24-hour clock time in Dili — "14:05" (or "14:05:09"). */
export function formatTime(
  input: DateInput,
  locale: string = "en",
  options: { seconds?: boolean } = {},
): string {
  return getFormatter(resolveIntlLocale(locale), {
    timeZone: APP_TIMEZONE,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    ...(options.seconds ? { second: "2-digit" } : {}),
  }).format(toDate(input));
}

/** Date and 24-hour time in Dili — "5 Dec 2026, 14:05". */
export function formatDateTime(
  input: DateInput,
  locale: string = "en",
  style: DateStyle = "medium",
): string {
  return `${formatDate(input, locale, style)}, ${formatTime(input, locale)}`;
}

/** Locale-independent "2026-12-05 14:05:09" in Dili — for logs, exports, labels. */
export function formatDiliStamp(input: DateInput): string {
  const p = getDiliParts(input);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

/** ISO-8601 with the Dili offset — "2026-12-05T14:05:09+09:00". */
export function toDiliIsoString(input: DateInput): string {
  const date = toDate(input);
  const offsetMinutes = Math.round(getDiliOffsetMs(date) / MS_PER_MINUTE);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${formatDiliStamp(date).replace(" ", "T")}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/** "2h 15m", "3d 4h", "45m", "<1m". Sign is ignored; callers pick the wording. */
export function formatDuration(ms: number): string {
  const total = Math.abs(ms);
  if (total < MS_PER_MINUTE) return "<1m";

  const days = Math.floor(total / (24 * MS_PER_HOUR));
  const hours = Math.floor((total % (24 * MS_PER_HOUR)) / MS_PER_HOUR);
  const minutes = Math.floor((total % MS_PER_HOUR) / MS_PER_MINUTE);

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${pad2(minutes)}m` : `${hours}h`;
  return `${minutes}m`;
}

// ── SLA ──────────────────────────────────────────────────────────────────────

export type SlaState = "ON_TRACK" | "AT_RISK" | "BREACHED";

export interface SlaStatus {
  state: SlaState;
  dueAt: Date;
  /** Positive while time remains, negative once overdue. */
  remainingMs: number;
}

/** Orders inside this window before the deadline are flagged AT_RISK. */
export const DEFAULT_SLA_AT_RISK_MS = 2 * MS_PER_HOUR;

/** Deadline = start + SLA hours of elapsed time. */
export function computeSlaDeadline(startedAt: DateInput, slaHours: number): Date {
  return addHours(startedAt, slaHours);
}

export function getSlaStatus(
  dueAt: DateInput,
  now: DateInput = new Date(),
  atRiskMs: number = DEFAULT_SLA_AT_RISK_MS,
): SlaStatus {
  const due = toDate(dueAt);
  const remainingMs = due.getTime() - toDate(now).getTime();
  const state: SlaState = remainingMs < 0 ? "BREACHED" : remainingMs <= atRiskMs ? "AT_RISK" : "ON_TRACK";
  return { state, dueAt: due, remainingMs };
}

// ── date-only values (@db.Date) ──────────────────────────────────────────────

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-12-05" → Date at 00:00:00Z, the shape Prisma uses for @db.Date. */
/** True for a real calendar date written YYYY-MM-DD (2026-02-31 is not). */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    parseDateOnly(value);
    return true;
  } catch {
    return false;
  }
}

export function parseDateOnly(value: string): Date {
  const match = DATE_ONLY_PATTERN.exec(value.trim());
  if (!match) throw new RangeError(`Expected YYYY-MM-DD, got "${value}"`);
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) {
    throw new RangeError(`Not a real calendar date: "${value}"`);
  }
  return date;
}

/** Date-only → "YYYY-MM-DD" (reads UTC fields, so the day never shifts). */
export function formatDateOnly(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Today's calendar date in Dili as a date-only value. */
export function todayInDili(now: DateInput = new Date()): Date {
  const p = getDiliParts(now);
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}

/** A calendar date a number of whole days away (negative = earlier); date-only in, date-only out. */
export function addDaysToDateOnly(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

/** Localised display of a date-only value without any time-zone shift. */
export function formatDateOnlyDisplay(
  date: Date,
  locale: string = "en",
  style: DateStyle = "medium",
): string {
  return formatDateInZone(date, locale, style, "UTC");
}

/**
 * Whole calendar days from today (in Dili) until the date-only value.
 * 0 = today, negative = in the past. Drives batch expiry alerts.
 */
export function daysUntil(dateOnly: Date, now: DateInput = new Date()): number {
  return Math.round((dateOnly.getTime() - todayInDili(now).getTime()) / (24 * MS_PER_HOUR));
}

/** A batch is usable through the end of its expiry date. */
export function isExpired(expiryDate: Date | null | undefined, now: DateInput = new Date()): boolean {
  return expiryDate ? daysUntil(expiryDate, now) < 0 : false;
}
