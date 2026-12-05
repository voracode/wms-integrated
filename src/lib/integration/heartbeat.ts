import { getRedis } from "./redis";

export interface WorkerHeartbeat {
  id: string;
  pid: number;
  startedAt: string;
  lastBeatAt: string;
  lastPollAt: string | null;
  published: number;
  delivered: number;
}

const PREFIX = "wms:worker:";
/** The set of worker ids that have beaten recently: reading it is one command, never a scan of the keyspace. */
const INDEX = "wms:workers";
/** A worker that has not beaten for this long is considered gone. */
export const HEARTBEAT_TTL_SECONDS = 20;

export async function writeHeartbeat(beat: WorkerHeartbeat): Promise<void> {
  const redis = getRedis();
  await redis.multi().set(`${PREFIX}${beat.id}`, JSON.stringify(beat), "EX", HEARTBEAT_TTL_SECONDS).sadd(INDEX, beat.id).expire(INDEX, HEARTBEAT_TTL_SECONDS * 6).exec();
}

export async function clearHeartbeat(id: string): Promise<void> {
  await getRedis().multi().del(`${PREFIX}${id}`).srem(INDEX, id).exec();
}

/** Wait (at most `ms`) for a connection that is still opening; the listener never outlives the wait. */
export async function whenReady(redis: ReturnType<typeof getRedis>, ms: number): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      redis.off("ready", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    redis.once("ready", done);
  });
}

/** Workers currently alive (an unreachable Redis reads as "none", which the monitor shows as a warning). */
export async function readHeartbeats(): Promise<WorkerHeartbeat[]> {
  try {
    const redis = getRedis();
    // The connection may still be opening (this process just started); judging "no worker" before it is ready would be a false alarm.
    await whenReady(redis, 1_500);
    const ids = await redis.smembers(INDEX);
    if (ids.length === 0) return [];
    const values = await redis.mget(ids.slice(0, 100).map((id) => `${PREFIX}${id}`));
    const alive: WorkerHeartbeat[] = [];
    const gone: string[] = [];
    values.forEach((value, i) => {
      if (!value) {
        gone.push(ids[i]!);
        return;
      }
      try {
        alive.push(JSON.parse(value) as WorkerHeartbeat);
      } catch {
        gone.push(ids[i]!);
      }
    });
    // A worker whose heartbeat key has expired leaves the index too, so the set never collects dead ids.
    if (gone.length > 0) await redis.srem(INDEX, ...gone).catch(() => undefined);
    return alive;
  } catch {
    return [];
  }
}
