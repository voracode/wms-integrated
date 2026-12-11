import { getRedis } from "../redis";

export interface RateResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window ends. */
  resetSeconds: number;
}

/**
 * Fixed one-minute window per API key, counted in Redis (shared by every web process). If Redis cannot be reached the
 * limiter falls back to counting in this process: limits stay approximately enforced (per process) instead of the API
 * going down with Redis or becoming unlimited.
 */
const local = new Map<string, number>();

export async function checkRate(keyId: string, limitPerMinute: number, nowMs: number = Date.now()): Promise<RateResult> {
  const window = Math.floor(nowMs / 60_000);
  const resetSeconds = Math.max(1, 60 - Math.floor((nowMs % 60_000) / 1000));
  const bucket = `wms:rl:${keyId}:${window}`;

  let count: number;
  try {
    const redis = getRedis();
    count = await redis.incr(bucket);
    if (count === 1) await redis.expire(bucket, 75);
  } catch {
    count = (local.get(bucket) ?? 0) + 1;
    local.set(bucket, count);
    if (local.size > 5_000) for (const key of local.keys()) if (!key.endsWith(`:${window}`)) local.delete(key);
  }
  return { allowed: count <= limitPerMinute, limit: limitPerMinute, remaining: Math.max(0, limitPerMinute - count), resetSeconds };
}
