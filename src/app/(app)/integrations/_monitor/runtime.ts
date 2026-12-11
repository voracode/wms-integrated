import "server-only";

import { readHeartbeats, type WorkerHeartbeat } from "@/lib/integration/heartbeat";
import { queueDepth, type QueueDepth } from "@/lib/integration/queue";
import { getRedis } from "@/lib/integration/redis";

/** How long the page waits for the shared Redis connection to come up before it calls Redis unreachable. */
const REDIS_WAIT_MS = 1_500;
/** The BullMQ connection retries forever when Redis is down, so a count must be given up on, not awaited. */
const QUEUE_TIMEOUT_MS = 2_500;

export interface HubRuntime {
  /** False when Redis could not be reached: worker status and queue depth are then unknown, not "zero". */
  redisReachable: boolean;
  workers: WorkerHeartbeat[];
  /** Null when the queue could not be read. */
  depth: QueueDepth | null;
}

/** Resolves to the value, or to null when it fails or takes longer than `ms`. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The shared connection fails commands fast while it is still connecting, so give it a moment on a cold start. */
async function redisIsReady(): Promise<boolean> {
  try {
    const redis = getRedis();
    if (redis.status === "ready") return true;
    return await new Promise<boolean>((resolve) => {
      function finish(ok: boolean): void {
        clearTimeout(timer);
        redis.off("ready", onReady);
        resolve(ok);
      }
      function onReady(): void {
        finish(true);
      }
      const timer = setTimeout(() => finish(false), REDIS_WAIT_MS);
      redis.once("ready", onReady);
    });
  } catch {
    return false;
  }
}

/** Live workers and the queue depth. Never throws: Redis being down is a state the overview shows, not an error. */
export async function loadRuntime(): Promise<HubRuntime> {
  if (!(await redisIsReady())) return { redisReachable: false, workers: [], depth: null };
  const [workers, depth] = await Promise.all([readHeartbeats(), withTimeout(queueDepth(), QUEUE_TIMEOUT_MS)]);
  return { redisReachable: true, workers, depth };
}
