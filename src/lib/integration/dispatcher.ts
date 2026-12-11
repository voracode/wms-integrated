import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { decryptSecret } from "../crypto";
import { getDb } from "../db";
import { getEnv } from "../env";

import { backoffDelayMs } from "./backoff";
import { BREAKER_REASON_PREFIX } from "./breaker";
import { postJson, type PostInput, type PostResult } from "./delivery-http";
import { ALL_EVENTS } from "./catalog";
import { decodeHeaders } from "./headers";
import { enqueueDelivery } from "./queue";
import { signWebhook } from "./signature";

/**
 * The delivery pipeline of the Integration Hub.
 *
 *   business change ──(same transaction)──▶ outbox_events (PENDING)
 *   pollOutbox ........ claims events (FOR UPDATE SKIP LOCKED), creates one webhook_delivery per subscribed endpoint,
 *                       marks the event PUBLISHED, then queues one BullMQ job per delivery
 *   deliver ........... the job: signs and POSTs the event, records the attempt, and either succeeds, schedules a
 *                       retry with exponential back-off, or parks the delivery in the dead-letter queue (status DEAD)
 *   recoverStale / requeueOverdue ... self-healing: a crashed worker or a lost Redis job only delays a delivery
 *
 * Guarantees: AT LEAST ONCE (a receiver that answers 2xx but whose answer is lost will see the event again — dedupe on
 * the event id), never lost (PostgreSQL is the record; Redis is only the clock), unordered across events.
 */

export const MAX_OUTBOX_ATTEMPTS = 10;
/** Deliveries one switched-off endpoint may hold back while it is off. */
export const MAX_HELD_DELIVERIES = 10_000;
const ACTIVE_IN_FLIGHT_STATUSES = ["PENDING", "RETRYING"] as const;

export interface DispatchConfig {
  batchSize: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  breakerThreshold: number;
  allowPrivateNetworks: boolean;
  /** An outbox event stuck in PROCESSING this long was abandoned by a crashed poller. */
  staleLockMs: number;
  /** A delivery stuck IN_FLIGHT this long lost its worker. */
  staleInFlightMs: number;
  /** A due delivery that nobody has started for this long is queued again. */
  overdueMs: number;
}

export interface DispatchDeps {
  db: PrismaClient;
  enqueue: (deliveryId: string, attemptCount: number, delayMs: number) => Promise<string>;
  send: (input: PostInput) => Promise<PostResult>;
  now: () => Date;
  random: () => number;
  config: DispatchConfig;
}

export function defaultDeps(): DispatchDeps {
  const env = getEnv();
  return {
    db: getDb(),
    enqueue: enqueueDelivery,
    send: postJson,
    now: () => new Date(),
    random: Math.random,
    config: {
      batchSize: env.OUTBOX_BATCH_SIZE,
      backoffBaseMs: env.WEBHOOK_BACKOFF_BASE_MS,
      backoffMaxMs: env.WEBHOOK_BACKOFF_MAX_MS,
      breakerThreshold: env.WEBHOOK_BREAKER_THRESHOLD,
      allowPrivateNetworks: env.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
      staleLockMs: 5 * 60_000,
      staleInFlightMs: Math.max(5 * 60_000, env.WEBHOOK_TIMEOUT_MS * 3),
      overdueMs: 60_000,
    },
  };
}

const clip = (text: string | null | undefined, max: number): string | null => (text ? text.slice(0, max) : null);

// ── outbox → deliveries ──────────────────────────────────────────────────────

/**
 * Claim a batch of pending events and fan each out to the endpoints subscribed to it. Safe to run in many processes at
 * once. Returns how many events were published.
 */
export async function pollOutbox(deps: DispatchDeps, workerId: string): Promise<number> {
  const { db, config } = deps;
  const claimed = await db.$queryRaw<{ id: string }[]>`
    UPDATE outbox_events SET status = 'PROCESSING', "lockedAt" = now(), "lockedBy" = ${workerId}, attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM outbox_events WHERE status = 'PENDING' AND "availableAt" <= now()
        ORDER BY "createdAt", id LIMIT ${config.batchSize}::int FOR UPDATE SKIP LOCKED)
    RETURNING id`;

  let published = 0;
  for (const { id } of claimed) {
    try {
      const deliveries = await fanOut(deps, id);
      published++;
      for (const delivery of deliveries) await queueDelivery(deps, delivery.id, 0, 0);
    } catch (error) {
      await releaseEventAfterFailure(deps, id, error);
    }
  }
  return published;
}

async function fanOut(deps: DispatchDeps, eventId: string): Promise<{ id: string }[]> {
  return deps.db.$transaction(async (tx) => {
    const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id: eventId }, select: { id: true, eventType: true, businessUnitId: true } });
    // Only endpoints of the event's business unit: each unit is its own company with its own systems.
    // Live endpoints, plus endpoints that are switched off but HAVE worked or failed before (a tripped breaker, an admin
    // pause): their deliveries are created and HELD, so switching them back on releases everything they missed. An
    // endpoint that has never run (created, never activated) is not given a backlog.
    const endpoints = await tx.webhookEndpoint.findMany({
      where: {
        // (The database always fills the unit; an event without one would go nowhere rather than everywhere.)
        ...(event.businessUnitId ? { businessUnitId: event.businessUnitId } : { id: { in: [] } }),
        OR: [{ isActive: true, disabledAt: null }, { OR: [{ lastSuccessAt: { not: null } }, { lastFailureAt: { not: null } }] }],
      },
      select: { id: true, subscribedEvents: true, maxAttempts: true, isActive: true, disabledAt: true },
    });
    const now = deps.now();
    const subscribed = endpoints.filter((e) => e.subscribedEvents.includes(event.eventType) || e.subscribedEvents.includes(ALL_EVENTS));
    const live = (e: { isActive: boolean; disabledAt: Date | null }) => e.isActive && !e.disabledAt;
    const targets: typeof subscribed = [];
    for (const endpoint of subscribed) {
      // A switched-off endpoint holds at most this many deliveries; beyond that the oldest backlog is already hopeless.
      if (!live(endpoint) && (await tx.webhookDelivery.count({ where: { endpointId: endpoint.id, status: "PENDING" } })) >= MAX_HELD_DELIVERIES) continue;
      targets.push(endpoint);
    }
    if (targets.length > 0) {
      await tx.webhookDelivery.createMany({
        data: targets.map((e) => ({ outboxEventId: event.id, endpointId: e.id, maxAttempts: e.maxAttempts, nextAttemptAt: live(e) ? now : null })),
        skipDuplicates: true,
      });
    }
    await tx.outboxEvent.update({ where: { id: event.id }, data: { status: "PUBLISHED", publishedAt: now, lockedAt: null, lockedBy: null, lastError: null } });
    // Only deliveries of live endpoints are queued now; held ones wait for the endpoint to be switched on.
    return tx.webhookDelivery.findMany({ where: { outboxEventId: event.id, status: "PENDING", bullJobId: null, endpoint: { isActive: true, disabledAt: null } }, select: { id: true } });
  });
}

async function releaseEventAfterFailure(deps: DispatchDeps, eventId: string, error: unknown): Promise<void> {
  const message = clip(error instanceof Error ? error.message : String(error), 500);
  const event = await deps.db.outboxEvent.findUnique({ where: { id: eventId }, select: { attempts: true } });
  const attempts = event?.attempts ?? MAX_OUTBOX_ATTEMPTS;
  if (attempts >= MAX_OUTBOX_ATTEMPTS) {
    await deps.db.outboxEvent.update({ where: { id: eventId }, data: { status: "FAILED", lastError: message, lockedAt: null, lockedBy: null } });
    return;
  }
  const delay = backoffDelayMs(attempts, deps.config.backoffBaseMs, deps.config.backoffMaxMs, deps.random);
  await deps.db.outboxEvent.update({
    where: { id: eventId },
    data: { status: "PENDING", lastError: message, availableAt: new Date(deps.now().getTime() + delay), lockedAt: null, lockedBy: null },
  });
}

/** Put the delivery on the queue and remember the job; a Redis outage leaves it for the reconciler. */
async function queueDelivery(deps: DispatchDeps, deliveryId: string, attemptCount: number, delayMs: number): Promise<void> {
  try {
    const jobId = await deps.enqueue(deliveryId, attemptCount, delayMs);
    await deps.db.webhookDelivery.update({ where: { id: deliveryId }, data: { bullJobId: jobId } });
  } catch {
    // Not queued: `requeueOverdue` notices a due delivery nobody started and tries again.
  }
}

// ── one delivery attempt ─────────────────────────────────────────────────────

export type DeliveryOutcome = "succeeded" | "retry" | "dead" | "skipped" | "paused";

/** Run one delivery attempt (the BullMQ job body). Never throws for a failed delivery: failure is recorded data. */
export async function deliver(deps: DispatchDeps, deliveryId: string): Promise<DeliveryOutcome> {
  const { db, config } = deps;
  const now = deps.now();

  // Claim: only one worker may run a given delivery, and never before it is due.
  const claimed = await db.webhookDelivery.updateMany({
    where: { id: deliveryId, status: { in: [...ACTIVE_IN_FLIGHT_STATUSES] }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date(now.getTime() + 1_000) } }] },
    data: { status: "IN_FLIGHT", lastAttemptAt: now },
  });
  if (claimed.count !== 1) return "skipped";

  const delivery = await db.webhookDelivery.findUniqueOrThrow({ where: { id: deliveryId }, include: { outboxEvent: true, endpoint: true } });
  const { endpoint, outboxEvent: event } = delivery;

  // A switched-off endpoint holds its deliveries (they are not lost); re-enabling it releases them.
  if (!endpoint.isActive || endpoint.disabledAt) {
    await db.webhookDelivery.update({ where: { id: deliveryId }, data: { status: "PENDING", nextAttemptAt: null, bullJobId: null } });
    return "paused";
  }

  const body = JSON.stringify({
    id: event.id,
    type: event.eventType,
    version: event.eventVersion,
    createdAt: event.createdAt.toISOString(),
    aggregate: { type: event.aggregateType, id: event.aggregateId },
    correlationId: event.correlationId,
    data: event.payload,
  });
  let result: PostResult;
  try {
    const secret = decryptSecret(endpoint.signingSecretEnc);
    const timestamp = Math.floor(deps.now().getTime() / 1000);
    result = await deps.send({
      url: new URL(endpoint.url),
      body,
      timeoutMs: Math.min(endpoint.timeoutMs, 60_000),
      allowPrivateNetworks: config.allowPrivateNetworks,
      headers: {
        ...decodeHeaders(endpoint.headers),
        "Content-Type": "application/json",
        "User-Agent": "WMS-Integration-Hub/1",
        "X-WMS-Event": event.eventType,
        "X-WMS-Event-Id": event.id,
        "X-WMS-Delivery": delivery.id,
        "X-WMS-Attempt": String(delivery.attemptCount + 1),
        "X-WMS-Timestamp": String(timestamp),
        "X-WMS-Signature": signWebhook(secret, timestamp, body),
      },
    });
  } catch (error) {
    // A broken endpoint record (bad URL, undecryptable secret) is a failed attempt, not a crashed worker.
    result = { status: null, snippet: "", durationMs: 0, error: clip(error instanceof Error ? error.message : String(error), 300) };
  }

  return record(deps, delivery, result);
}

async function record(
  deps: DispatchDeps,
  delivery: { id: string; attemptCount: number; maxAttempts: number; endpointId: string },
  result: PostResult,
): Promise<DeliveryOutcome> {
  const { db, config } = deps;
  const at = deps.now();
  const attemptNo = delivery.attemptCount + 1;
  const success = result.error === null && result.status !== null && result.status >= 200 && result.status < 300;
  // 410 Gone: the receiver says the endpoint no longer exists; retrying cannot help.
  const permanent = !success && result.status === 410;
  const exhausted = attemptNo >= delivery.maxAttempts;
  const failureText = clip(result.error ?? (result.status !== null ? `HTTP ${result.status}` : "no response"), 500);

  // Filled in inside the transaction below (a holder, so the compiler does not narrow it to its first value).
  const state: { outcome: DeliveryOutcome; nextDelay: number } = { outcome: "succeeded", nextDelay: 0 };
  await db.$transaction(async (tx) => {
    // Decide what this attempt means for the delivery …
    let data: Prisma.WebhookDeliveryUpdateManyMutationInput;
    if (success) {
      data = { status: "SUCCEEDED", attemptCount: attemptNo, deliveredAt: at, lastHttpStatus: result.status, lastError: null, nextAttemptAt: null };
    } else if (permanent || exhausted) {
      state.outcome = "dead";
      data = {
        status: "DEAD", attemptCount: attemptNo, lastHttpStatus: result.status, lastError: failureText, nextAttemptAt: null,
        deadLetteredAt: at, deadLetterReason: permanent ? "The receiver answered 410 Gone" : `Gave up after ${attemptNo} attempts: ${failureText}`,
      };
    } else {
      state.outcome = "retry";
      state.nextDelay = backoffDelayMs(attemptNo, config.backoffBaseMs, config.backoffMaxMs, deps.random);
      data = { status: "RETRYING", attemptCount: attemptNo, lastHttpStatus: result.status, lastError: failureText, nextAttemptAt: new Date(at.getTime() + state.nextDelay), bullJobId: null };
    }

    // … but only if this worker still owns the attempt. A worker that stalled past the stale-in-flight limit has had its
    // delivery handed to another one; its late answer must not overwrite the newer result.
    const applied = await tx.webhookDelivery.updateMany({ where: { id: delivery.id, status: "IN_FLIGHT", attemptCount: delivery.attemptCount }, data });
    if (applied.count !== 1) {
      state.outcome = "skipped";
      return;
    }
    await tx.webhookDeliveryAttempt.create({
      data: { deliveryId: delivery.id, attemptNo, startedAt: new Date(at.getTime() - result.durationMs), durationMs: result.durationMs, httpStatus: result.status, success, error: success ? null : failureText, responseSnippet: clip(result.snippet, 2000) },
    });

    if (success) {
      await tx.webhookEndpoint.update({ where: { id: delivery.endpointId }, data: { consecutiveFailures: 0, lastSuccessAt: at } });
      return;
    }

    // Circuit breaker: an endpoint that keeps failing is switched off so it stops absorbing workers and retries.
    const endpoint = await tx.webhookEndpoint.update({ where: { id: delivery.endpointId }, data: { consecutiveFailures: { increment: 1 }, lastFailureAt: at } });
    if (endpoint.isActive && endpoint.consecutiveFailures >= config.breakerThreshold) {
      await tx.webhookEndpoint.update({
        where: { id: endpoint.id },
        data: { isActive: false, disabledAt: at, disabledReason: `${BREAKER_REASON_PREFIX}${endpoint.consecutiveFailures} failed deliveries in a row (last: ${failureText})` },
      });
    }
  });
  if (state.outcome === "retry") await queueDelivery(deps, delivery.id, attemptNo, state.nextDelay);
  return state.outcome;
}

// ── self-healing ─────────────────────────────────────────────────────────────

/** Give back work that a crashed process was holding. Returns how many rows were released. */
export async function recoverStale(deps: DispatchDeps): Promise<{ events: number; deliveries: number }> {
  const now = deps.now();
  const events = await deps.db.outboxEvent.updateMany({
    where: { status: "PROCESSING", lockedAt: { lt: new Date(now.getTime() - deps.config.staleLockMs) } },
    data: { status: "PENDING", lockedAt: null, lockedBy: null, lastError: "Released after a poller stopped holding it" },
  });
  // The attempt it was making is counted: whether the request reached the receiver is unknown.
  const stuck = await deps.db.webhookDelivery.findMany({
    where: { status: "IN_FLIGHT", lastAttemptAt: { lt: new Date(now.getTime() - deps.config.staleInFlightMs) } },
    select: { id: true, attemptCount: true, maxAttempts: true },
    take: 200,
  });
  let deliveries = 0;
  for (const delivery of stuck) {
    const dead = delivery.attemptCount + 1 >= delivery.maxAttempts;
    const changed = await deps.db.webhookDelivery.updateMany({
      where: { id: delivery.id, status: "IN_FLIGHT" },
      data: dead
        ? { status: "DEAD", attemptCount: delivery.attemptCount + 1, deadLetteredAt: now, deadLetterReason: "The worker stopped while sending and no attempts were left", nextAttemptAt: null }
        : { status: "RETRYING", attemptCount: delivery.attemptCount + 1, nextAttemptAt: now, lastError: "The worker stopped while sending", bullJobId: null },
    });
    deliveries += changed.count;
  }
  return { events: events.count, deliveries };
}

/** Queue due deliveries that have no job (Redis was down, a job was lost, an endpoint was re-enabled). */
export async function requeueOverdue(deps: DispatchDeps): Promise<number> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - deps.config.overdueMs);
  const due = await deps.db.webhookDelivery.findMany({
    where: {
      status: { in: [...ACTIVE_IN_FLIGHT_STATUSES] },
      endpoint: { isActive: true, disabledAt: null },
      // Due for a while AND untouched for a while (queueing it touches the row), so a backlog is not re-queued every cycle.
      updatedAt: { lte: cutoff },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: cutoff } }],
    },
    select: { id: true, attemptCount: true },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  for (const delivery of due) await queueDelivery(deps, delivery.id, delivery.attemptCount, 0);
  return due.length;
}

/** Housekeeping: expired idempotency keys. */
export async function purgeExpired(deps: DispatchDeps): Promise<number> {
  const result = await deps.db.idempotencyLog.deleteMany({ where: { expiresAt: { lt: deps.now() } } });
  return result.count;
}
