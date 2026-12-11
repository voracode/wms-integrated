import { Queue } from "bullmq";

import { createQueueConnection } from "./redis";

export const WEBHOOK_QUEUE = "wms-webhooks";

const globalForQueue = globalThis as unknown as { __wmsWebhookQueue?: Queue };

export function getWebhookQueue(): Queue {
  globalForQueue.__wmsWebhookQueue ??= new Queue(WEBHOOK_QUEUE, {
    connection: createQueueConnection(),
    defaultJobOptions: { removeOnComplete: { age: 3_600, count: 1_000 }, removeOnFail: { age: 86_400, count: 5_000 }, attempts: 1 },
  });
  return globalForQueue.__wmsWebhookQueue;
}

/**
 * Schedule one delivery attempt. The database row, not this job, is the record of truth: if the job is ever lost the
 * reconciler enqueues it again, and a duplicate job is harmless because a worker must first CLAIM the delivery in the
 * database (the second one finds it already taken and does nothing). Every job therefore gets a fresh id.
 */
export async function enqueueDelivery(deliveryId: string, attemptCount: number, delayMs = 0): Promise<string> {
  const jobId = `d_${deliveryId}_${attemptCount}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  // BullMQ waits for a dead Redis forever; bounded, the callers' "queue it later" fallback (the sweep) really works.
  await Promise.race([
    getWebhookQueue().add("deliver", { deliveryId }, { jobId, delay: Math.max(0, Math.round(delayMs)) }),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("Redis did not answer in time")), 3_000)),
  ]);
  return jobId;
}

export interface QueueDepth {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

/** Queue sizes. BullMQ retries a dead Redis forever, so the call is bounded: it rejects after 3 s instead of hanging. */
export async function queueDepth(): Promise<QueueDepth> {
  const counts = await Promise.race([
    getWebhookQueue().getJobCounts("waiting", "active", "delayed", "failed"),
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("Redis did not answer in time")), 3_000)),
  ]);
  return { waiting: counts.waiting ?? 0, active: counts.active ?? 0, delayed: counts.delayed ?? 0, failed: counts.failed ?? 0 };
}
