/**
 * Order SLA: every order carries the moment by which it must ship (`slaDueAt` = ordered at + the channel's promise).
 * The queue works the most urgent first. Pure functions, so the screen, the dashboard and the tests agree.
 */

export type SlaState = "OK" | "AT_RISK" | "BREACHED";

/** Orders due within this many minutes are flagged AT_RISK unless the `outbound.sla.at_risk_minutes` setting says otherwise. */
export const DEFAULT_AT_RISK_MINUTES = 120;

/** Minutes until the deadline, rounded down; negative once it has passed. */
export function minutesToDue(dueAt: Date, now: Date): number {
  return Math.floor((dueAt.getTime() - now.getTime()) / 60_000);
}

export function slaState(dueAt: Date, now: Date, atRiskMinutes: number = DEFAULT_AT_RISK_MINUTES): SlaState {
  const minutes = minutesToDue(dueAt, now);
  if (minutes < 0) return "BREACHED";
  return minutes <= atRiskMinutes ? "AT_RISK" : "OK";
}

/** Sort rank: breached first, then at risk, then fine. */
export const SLA_RANK: Record<SlaState, number> = { BREACHED: 0, AT_RISK: 1, OK: 2 };

export const PRIORITY_RANK = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 } as const;

/**
 * The order in which waiting orders should be worked: the earliest deadline first (a breached order is simply the
 * earliest of all), and between two orders due at the same moment the higher priority first.
 */
export function compareForQueue(
  a: { slaDueAt: Date; priority: keyof typeof PRIORITY_RANK; id: string },
  b: { slaDueAt: Date; priority: keyof typeof PRIORITY_RANK; id: string },
): number {
  return a.slaDueAt.getTime() - b.slaDueAt.getTime() || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** "2 h 15 min", "45 min" — the size of a duration, never negative (callers decide the wording for overdue). */
export function describeMinutes(minutes: number): { hours: number; minutes: number } {
  const total = Math.abs(minutes);
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}
