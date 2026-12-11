import Redis from "ioredis";

import { getEnv } from "../env";

/**
 * Redis connections. Redis only carries the queue and rate-limit counters: every fact that matters (events,
 * deliveries, attempts) lives in PostgreSQL, so losing Redis delays deliveries but never loses one.
 */

const globalForRedis = globalThis as unknown as { __wmsRedis?: Redis };

/** Shared connection for short commands (rate limiting, heartbeat). Fails fast instead of queueing forever. */
export function getRedis(): Redis {
  globalForRedis.__wmsRedis ??= new Redis(getEnv().REDIS_URL, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 3_000,
    lazyConnect: false,
  }).on("error", () => undefined);
  return globalForRedis.__wmsRedis;
}

/** A dedicated connection for BullMQ (it requires `maxRetriesPerRequest: null`). */
export function createQueueConnection(): Redis {
  return new Redis(getEnv().REDIS_URL, { maxRetriesPerRequest: null }).on("error", () => undefined);
}
