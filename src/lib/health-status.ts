export type HealthState = "ok" | "degraded" | "down";

export interface HealthChecks {
  database: boolean;
  redis: boolean;
  worker: boolean;
}

/** Combine the three answers into a status: no database = down, no Redis or no worker = degraded, otherwise ok. */
export function healthStatus(checks: HealthChecks): HealthState {
  if (!checks.database) return "down";
  return checks.redis && checks.worker ? "ok" : "degraded";
}
