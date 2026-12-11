/**
 * Pure KPI arithmetic shared by the analytics screens, so every ratio is defined once and unit-tested.
 * Inputs are plain numbers (callers convert Prisma decimals); nothing here touches the database.
 */

/** part / whole as a percentage with one decimal; null when there is nothing to divide by. */
export function percent(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

/** Plain ratio rounded to `digits`; null when the divisor is not positive. */
export function ratio(numerator: number, divisor: number, digits = 2): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(divisor) || divisor <= 0) return null;
  const factor = 10 ** digits;
  return Math.round((numerator / divisor) * factor) / factor;
}

/** Change against a previous value as a percentage (+12.5 = 12.5 % more); null when there is no baseline. */
export function changePercent(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

/** The p-th percentile (0..1) of a list by linear interpolation; null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  const clean = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const rank = Math.min(1, Math.max(0, p)) * (clean.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return clean[low]! + (clean[high]! - clean[low]!) * (rank - low);
}

// ── ABC classification ───────────────────────────────────────────────────────

export type AbcClassName = "A" | "B" | "C";

export interface AbcThresholds {
  /** Cumulative share (%) of consumption value covered by class A. */
  a: number;
  /** Cumulative share (%) covered by A and B together. */
  b: number;
}

export const DEFAULT_ABC_THRESHOLDS: AbcThresholds = { a: 80, b: 95 };

export interface AbcInput {
  id: string;
  code: string;
  /** Consumption value in the window (units × cost). */
  value: number;
}

export interface AbcRow extends AbcInput {
  /** This item's share of the total, %. */
  share: number;
  /** Cumulative share up to and including this item, %. */
  cumulative: number;
  abc: AbcClassName;
  rank: number;
}

/** Valid thresholds: 0 < a < b ≤ 100. */
export function validAbcThresholds(t: AbcThresholds): boolean {
  return Number.isFinite(t.a) && Number.isFinite(t.b) && t.a > 0 && t.a < t.b && t.b <= 100;
}

/**
 * Pareto classification: items sorted by value (largest first; ties by code so the result is stable), then walked until
 * the running share reaches the thresholds. An item is class A when the share BEFORE it is still under `a` (so the item
 * that crosses the line stays in A), B while under `b`, otherwise C. Items with no consumption are always C.
 */
export function classifyAbc(items: readonly AbcInput[], thresholds: AbcThresholds = DEFAULT_ABC_THRESHOLDS): AbcRow[] {
  const sorted = [...items].sort((x, y) => y.value - x.value || x.code.localeCompare(y.code));
  const total = sorted.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  let running = 0;
  return sorted.map((item, index) => {
    const value = Math.max(0, item.value);
    const before = total > 0 ? (running / total) * 100 : 100;
    running += value;
    const cumulative = total > 0 ? (running / total) * 100 : 100;
    const abc: AbcClassName = value <= 0 ? "C" : before < thresholds.a - 1e-9 ? "A" : before < thresholds.b - 1e-9 ? "B" : "C";
    return { ...item, value, share: total > 0 ? Math.round((value / total) * 10_000) / 100 : 0, cumulative: Math.round(cumulative * 100) / 100, abc, rank: index + 1 };
  });
}

// ── labor ────────────────────────────────────────────────────────────────────

export interface LaborTotals {
  /** Records (tasks) logged. */
  tasks: number;
  units: number;
  /** Units of the records that have a duration (the only ones speed is computed from). */
  timedUnits: number;
  /** Seconds of the records that have a duration. */
  seconds: number;
  /** Tasks that have a duration (rates are computed over these only). */
  timedTasks: number;
  errors: number;
}

export interface LaborRates {
  hours: number;
  /** Units per hour over the timed work; null with no timed work. */
  unitsPerHour: number | null;
  /** Average seconds per timed task. */
  secondsPerTask: number | null;
  /** Errors per 100 units; null without units. */
  errorsPer100Units: number | null;
}

export function laborRates(totals: LaborTotals): LaborRates {
  return {
    hours: Math.round((totals.seconds / 3600) * 100) / 100,
    unitsPerHour: totals.seconds > 0 ? Math.round((totals.timedUnits / (totals.seconds / 3600)) * 10) / 10 : null,
    secondsPerTask: totals.timedTasks > 0 ? Math.round(totals.seconds / totals.timedTasks) : null,
    errorsPer100Units: totals.units > 0 ? Math.round((totals.errors / totals.units) * 1000) / 10 : null,
  };
}

export const EMPTY_LABOR: LaborTotals = { tasks: 0, units: 0, timedUnits: 0, seconds: 0, timedTasks: 0, errors: 0 };

export function addLabor(a: LaborTotals, b: LaborTotals): LaborTotals {
  return { tasks: a.tasks + b.tasks, units: a.units + b.units, timedUnits: a.timedUnits + b.timedUnits, seconds: a.seconds + b.seconds, timedTasks: a.timedTasks + b.timedTasks, errors: a.errors + b.errors };
}
