import "server-only";

import { getDb } from "./db";
import { healthStatus, type HealthChecks, type HealthState } from "./health-status";
import { readHeartbeats, whenReady } from "./integration/heartbeat";
import { getRedis } from "./integration/redis";

/**
 * Readiness of the running system, for the load balancer, PM2 and the uptime monitor. Deliberately small and free of
 * business data: three yes/no answers and a status. Every probe has its own short deadline so a hung dependency makes
 * the endpoint answer "down" quickly instead of hanging.
 *
 *  • database — `SELECT 1` within 2 s. Without it nothing works: HTTP 503.
 *  • redis    — PING within 1.5 s. Without it webhooks and rate limits degrade (the in-memory fallback keeps the API up).
 *  • worker   — at least one worker heartbeat younger than 30 s. Without it deliveries wait in the outbox: degraded.
 */

export type { HealthState };

export interface HealthReport {
  status: HealthState;
  checks: HealthChecks;
  uptimeSeconds: number;
  /** ISO time of the check. */
  at: string;
}

const withDeadline = async <T>(work: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

async function pingRedis(): Promise<boolean> {
  const redis = getRedis();
  // A process that has just started is still opening its connection; that is not an outage.
  await whenReady(redis, 1_000);
  return (await redis.ping()) === "PONG";
}

/** Probes are shared for this long: a flood of requests costs one set of probes per interval, not one per request. */
const CACHE_MS = 3_000;
let cached: { at: number; report: Promise<HealthReport> } | undefined;

/** The report for the HTTP endpoint: at most one real check per `CACHE_MS` in this process, concurrent callers share it. */
export function checkHealthShared(): Promise<HealthReport> {
  const now = Date.now();
  if (!cached || now - cached.at > CACHE_MS) cached = { at: now, report: checkHealth() };
  return cached.report;
}

export async function checkHealth(now: Date = new Date()): Promise<HealthReport> {
  const [database, redis, beats] = await Promise.all([
    withDeadline(getDb().$queryRaw`SELECT 1`.then(() => true), 2_000),
    withDeadline(pingRedis(), 2_000),
    withDeadline(readHeartbeats(), 1_500),
  ]);
  const checks = {
    database: database === true,
    redis: redis === true,
    worker: Array.isArray(beats) && beats.some((b) => now.getTime() - new Date(b.lastBeatAt).getTime() < 30_000),
  };
  return { status: healthStatus(checks), checks, uptimeSeconds: Math.round(process.uptime()), at: now.toISOString() };
}
