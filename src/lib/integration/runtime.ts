import { hostname } from "node:os";

import { Worker } from "bullmq";

import { getEnv } from "../env";
import { draftRequisitions } from "../inventory/requisitions";

import { publishAtpChanges } from "./atp";
import { defaultDeps, deliver, pollOutbox, purgeExpired, recoverStale, requeueOverdue, type DispatchDeps } from "./dispatcher";
import { clearHeartbeat, writeHeartbeat, type WorkerHeartbeat } from "./heartbeat";
import { getWebhookQueue, WEBHOOK_QUEUE } from "./queue";
import { createQueueConnection } from "./redis";

export interface HubRuntime {
  id: string;
  stop(): Promise<void>;
}

/**
 * Start everything one worker process does: the BullMQ consumer that sends deliveries, the outbox poller, the
 * self-healing sweep and the heartbeat. Any number of these can run at once (the database claims make them cooperate).
 */
export function startHub(deps: DispatchDeps = defaultDeps(), log: (line: string) => void = (line) => console.log(line)): HubRuntime {
  const env = getEnv();
  const id = `${hostname()}:${process.pid}`;
  const stats = { published: 0, delivered: 0, lastPollAt: null as string | null };
  const startedAt = new Date().toISOString();
  let stopping = false;

  const worker = new Worker(
    WEBHOOK_QUEUE,
    async (job) => {
      const outcome = await deliver(deps, String(job.data.deliveryId));
      if (outcome === "succeeded") stats.delivered++;
      return outcome;
    },
    { connection: createQueueConnection(), concurrency: env.WEBHOOK_CONCURRENCY },
  );
  worker.on("error", (error) => log(`[hub] queue error: ${error.message}`));
  worker.on("failed", (job, error) => log(`[hub] job ${job?.id ?? "?"} crashed: ${error.message}`));

  const timers: ReturnType<typeof setTimeout>[] = [];
  const every = (ms: number, work: () => Promise<void>, label: string) => {
    const tick = async () => {
      if (stopping) return;
      try {
        await work();
      } catch (error) {
        log(`[hub] ${label} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!stopping) timers.push(setTimeout(tick, ms));
    };
    timers.push(setTimeout(tick, 0));
  };

  every(env.OUTBOX_POLL_INTERVAL_MS, async () => {
    // Drain: while a full batch keeps coming, do not wait for the next tick.
    for (let round = 0; round < 20 && !stopping; round++) {
      const count = await pollOutbox(deps, id);
      stats.published += count;
      stats.lastPollAt = new Date().toISOString();
      if (count < deps.config.batchSize) break;
    }
  }, "outbox poll");

  every(30_000, async () => {
    const released = await recoverStale(deps);
    const requeued = await requeueOverdue(deps);
    if (released.events + released.deliveries + requeued > 0) log(`[hub] sweep: released ${released.events} events / ${released.deliveries} deliveries, requeued ${requeued}`);
  }, "sweep");

  every(10 * 60_000, async () => {
    await purgeExpired(deps);
  }, "housekeeping");

  // Reorder drafting (setting `replenishment.auto_draft_enabled`): what is below its reorder point is drafted into
  // purchase requisitions for a manager to approve. Repeating it is harmless (a SKU is never requisitioned twice).
  every(60 * 60_000, async () => {
    const setting = await deps.db.systemSetting.findUnique({ where: { key: "replenishment.auto_draft_enabled" } });
    // Same default the settings screen shows: on, unless an administrator switched it off.
    if (setting?.value === false) return;
    for (const warehouse of await deps.db.warehouse.findMany({ where: { isActive: true }, select: { id: true } })) {
      const drafted = await draftRequisitions(warehouse.id, null);
      if (drafted.requisitions > 0) log(`[hub] drafted ${drafted.requisitions} requisition(s) with ${drafted.lines} line(s)`);
    }
  }, "requisition drafting");

  // Available-to-promise changes are announced to the sales channels (`stock.atp_changed`) once a minute.
  every(60_000, async () => {
    // Setting `atp.push_enabled` (Administration → Settings): switched off = nothing is announced, nothing is remembered.
    const enabled = await deps.db.systemSetting.findUnique({ where: { key: "atp.push_enabled" }, select: { value: true } });
    if (enabled?.value === false) return;
    const result = await publishAtpChanges();
    if (result.changes > 0) log(`[hub] announced ${result.changes} available-to-promise change(s)`);
  }, "ATP publishing");

  every(5_000, async () => {
    const beat: WorkerHeartbeat = { id, pid: process.pid, startedAt, lastBeatAt: new Date().toISOString(), lastPollAt: stats.lastPollAt, published: stats.published, delivered: stats.delivered };
    await writeHeartbeat(beat);
  }, "heartbeat");

  log(`[hub] worker ${id} started (poll ${env.OUTBOX_POLL_INTERVAL_MS} ms, concurrency ${env.WEBHOOK_CONCURRENCY})`);

  return {
    id,
    async stop() {
      stopping = true;
      for (const timer of timers) clearTimeout(timer);
      await worker.close();
      await getWebhookQueue().close().catch(() => undefined);
      await clearHeartbeat(id).catch(() => undefined);
      log(`[hub] worker ${id} stopped`);
    },
  };
}
