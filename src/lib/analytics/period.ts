import { addDaysToDateOnly, addDiliDays, formatDateOnly, parseDateOnly, parseDiliLocal, toDiliDateKey } from "../datetime";

/**
 * The reporting window of the analytics screens: whole Dili calendar days, `from` and `to` both included.
 * Pure (no database), so the rules are unit-tested.
 */

export const MAX_PERIOD_DAYS = 366;
export const DEFAULT_PERIOD_DAYS = 30;
export const PERIOD_PRESETS = [7, 30, 90, 365] as const;

export interface Period {
  /** First Dili day, "YYYY-MM-DD". */
  fromKey: string;
  /** Last Dili day (included), "YYYY-MM-DD". */
  toKey: string;
  /** First instant of the window (00:00 Dili of `fromKey`). */
  from: Date;
  /** First instant AFTER the window (00:00 Dili of the day after `toKey`): use `< to`. */
  to: Date;
  /** Number of calendar days in the window. */
  days: number;
}

const DAY_MS = 86_400_000;

function validKey(value: string | undefined): Date | null {
  if (!value) return null;
  try {
    return parseDateOnly(value);
  } catch {
    return null;
  }
}

/**
 * Read `?from=&to=` (both optional). Anything unreadable falls back to the default (the last 30 days up to today); an
 * end in the future is pulled back to today; a start after the end swaps the two; a window longer than a year is
 * shortened from its start.
 */
export function parsePeriod(raw: { from?: string; to?: string }, now: Date = new Date()): Period {
  const today = parseDateOnly(toDiliDateKey(now));
  let to = validKey(raw.to) ?? today;
  if (to.getTime() > today.getTime()) to = today;
  let from = validKey(raw.from) ?? addDaysToDateOnly(to, -(DEFAULT_PERIOD_DAYS - 1));
  if (from.getTime() > to.getTime()) [from, to] = [to, from];
  const spanDays = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
  if (spanDays > MAX_PERIOD_DAYS) from = addDaysToDateOnly(to, -(MAX_PERIOD_DAYS - 1));

  const fromKey = formatDateOnly(from);
  const toKey = formatDateOnly(to);
  return {
    fromKey,
    toKey,
    from: parseDiliLocal(fromKey),
    to: addDiliDays(parseDiliLocal(toKey), 1),
    days: Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1,
  };
}

/** Every day key of the window, oldest first (for charts that must show days with nothing on them). */
export function periodDayKeys(period: Pick<Period, "fromKey" | "days">): string[] {
  const start = parseDateOnly(period.fromKey);
  return Array.from({ length: period.days }, (_, i) => formatDateOnly(addDaysToDateOnly(start, i)));
}

/** The window of `days` days that ends today (a preset button). */
export function presetPeriod(days: number, now: Date = new Date()): Period {
  const to = toDiliDateKey(now);
  return parsePeriod({ from: formatDateOnly(addDaysToDateOnly(parseDateOnly(to), -(Math.max(1, days) - 1))), to }, now);
}

/** The window of the same length that ends the day before this one starts (to show "vs the previous period"). */
export function previousPeriod(period: Period): Period {
  const end = addDaysToDateOnly(parseDateOnly(period.fromKey), -1);
  const start = addDaysToDateOnly(end, -(period.days - 1));
  return {
    fromKey: formatDateOnly(start),
    toKey: formatDateOnly(end),
    from: parseDiliLocal(formatDateOnly(start)),
    to: addDiliDays(parseDiliLocal(formatDateOnly(end)), 1),
    days: period.days,
  };
}
