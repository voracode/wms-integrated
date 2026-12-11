import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { DEFAULT_AT_RISK_MINUTES, type SlaState } from "@/lib/outbound/sla";

/** The at-risk window in minutes: the `outbound.sla.at_risk_minutes` setting, else the built-in default. */
export async function getAtRiskMinutes(): Promise<number> {
  const setting = await getDb().systemSetting.findUnique({ where: { key: "outbound.sla.at_risk_minutes" } });
  const raw = setting?.value;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value >= 0 && value <= 100_000 ? Math.round(value) : DEFAULT_AT_RISK_MINUTES;
}

const MINUTE = 60_000;

/**
 * The deadline range that corresponds to an SLA state, matching `slaState()` exactly:
 * breached = past due, at risk = due within the window (whole minutes, so one extra minute is allowed), else on track.
 */
export function slaDeadlineFilter(state: SlaState, now: Date, atRiskMinutes: number): Prisma.DateTimeFilter {
  const edge = new Date(now.getTime() + (atRiskMinutes + 1) * MINUTE);
  if (state === "BREACHED") return { lt: now };
  if (state === "AT_RISK") return { gte: now, lt: edge };
  return { gte: edge };
}

export const isSlaState = (value: string | undefined): value is SlaState => value === "OK" || value === "AT_RISK" || value === "BREACHED";
