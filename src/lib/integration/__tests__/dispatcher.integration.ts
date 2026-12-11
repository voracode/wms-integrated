/**
 * The delivery pipeline against a real PostgreSQL and a real local HTTP receiver: outbox fan-out, signed delivery,
 * exponential back-off, dead letters and replay, the circuit breaker, pause/resume, concurrent pollers, the private-
 * address guard and crash recovery. Redis is replaced by a recording fake: the database is the record of truth.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { encryptSecret } from "../../crypto";
import { getDb } from "../../db";
import { type Actor } from "../../domain";
import { enqueueEvent } from "../../outbox";
import { replayDelivery, replayDeadLetters, setEndpointActive } from "../admin";
import { postJson } from "../delivery-http";
import { deliver, pollOutbox, recoverStale, requeueOverdue, type DispatchDeps } from "../dispatcher";
import { encodeHeaders } from "../headers";
import { verifyWebhookSignature } from "../signature";

// Replay and ping queue jobs through BullMQ; the tests only need to know they were asked to.
vi.mock("../queue", () => ({
  enqueueDelivery: vi.fn(async (id: string, attempt: number) => `job_${id}_${attempt}`),
  getWebhookQueue: vi.fn(),
  queueDepth: vi.fn(async () => ({ waiting: 0, active: 0, delayed: 0, failed: 0 })),
}));

const db = getDb();
const SECRET = "whsec_integration_test_secret";

interface Seen { headers: http.IncomingHttpHeaders; body: string }
const seen: Seen[] = [];
let respond: (request: Seen) => { status: number; delayMs?: number } = () => ({ status: 200 });
let server: http.Server;
let baseUrl = "";

let skew = 0;
const queued: { id: string; attempt: number; delay: number }[] = [];
function makeDeps(over: Partial<DispatchDeps["config"]> = {}): DispatchDeps {
  return {
    db,
    enqueue: async (id, attempt, delay) => {
      queued.push({ id, attempt, delay });
      return `job_${id}_${attempt}`;
    },
    send: postJson,
    now: () => new Date(Date.now() + skew),
    random: () => 0.5, // jitter factor exactly 1
    config: { batchSize: 50, backoffBaseMs: 5_000, backoffMaxMs: 600_000, breakerThreshold: 100, allowPrivateNetworks: true, staleLockMs: 5 * 60_000, staleInFlightMs: 5 * 60_000, overdueMs: 60_000, ...over },
  };
}

let manager: Actor;
let admin: Actor;
async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function endpoint(over: { events?: string[]; active?: boolean; maxAttempts?: number; timeoutMs?: number; url?: string; headers?: Record<string, string> } = {}) {
  const active = over.active ?? true;
  return db.webhookEndpoint.create({
    data: {
      name: `Test hook ${randomUUID().slice(0, 8)}`, system: "ERP", url: over.url ?? `${baseUrl}/hook`, subscribedEvents: over.events ?? ["integration.ping"],
      signingSecretEnc: encryptSecret(SECRET), isActive: active, disabledAt: active ? null : new Date(), timeoutMs: over.timeoutMs ?? 3_000, maxAttempts: over.maxAttempts ?? 3,
      headers: over.headers ? (encodeHeaders(over.headers) ?? undefined) : undefined,
    },
  });
}

async function event(type = "integration.ping") {
  const id = await enqueueEvent(db, { aggregateType: "Test", aggregateId: randomUUID(), eventType: type, dedupeKey: `${type}:${randomUUID()}`, correlationId: "TEST-1", payload: { hello: "world", n: 1 } });
  return db.outboxEvent.findUniqueOrThrow({ where: { id } });
}

/**
 * Run the poller until this event is published. `held` = false (default): the deliveries of live endpoints; true: every
 * delivery, including the ones held for switched-off endpoints that have run before (earlier tests leave such endpoints).
 */
async function publish(deps: DispatchDeps, eventId: string, held = false) {
  for (let i = 0; i < 5; i++) {
    await pollOutbox(deps, "test-worker");
    if ((await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status === "PUBLISHED") break;
  }
  return db.webhookDelivery.findMany({ where: { outboxEventId: eventId, ...(held ? {} : { endpoint: { isActive: true, disabledAt: null } }) }, orderBy: { createdAt: "asc" } });
}

beforeAll(async () => {
  [manager, admin] = [await actorFor("manager@wms.local"), await actorFor("admin@wms.local")];
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const entry = { headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(entry);
      const { status, delayMs } = respond(entry);
      setTimeout(() => {
        response.writeHead(status, { "Content-Type": "text/plain" });
        response.end(status >= 200 && status < 300 ? "ok" : `error ${status}`);
      }, delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Other suites leave events that were never published (no poller runs in tests); keep them out of these runs.
  await db.outboxEvent.updateMany({ where: { status: { in: ["PENDING", "PROCESSING"] } }, data: { status: "PUBLISHED" } });
  await db.webhookEndpoint.updateMany({ data: { isActive: false, disabledAt: new Date() } });
});

beforeEach(async () => {
  // A test that failed half-way must not leave a live endpoint behind to receive the next test's events.
  await db.webhookEndpoint.updateMany({ where: { name: { startsWith: "Test hook" } }, data: { isActive: false, disabledAt: new Date() } });
  seen.length = 0;
  queued.length = 0;
  skew = 0;
  respond = () => ({ status: 200 });
});

afterAll(async () => {
  await db.webhookEndpoint.updateMany({ where: { name: { startsWith: "Test hook" } }, data: { isActive: false, disabledAt: new Date() } });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.$disconnect();
});

describe("outbox → deliveries", () => {
  it("fans an event out to every ACTIVE endpoint subscribed to its type (or to everything) and to nobody else", async () => {
    const [subscribed, wildcard, other, off] = [await endpoint({ events: ["integration.ping"] }), await endpoint({ events: ["*"] }), await endpoint({ events: ["order.shipped"] }), await endpoint({ events: ["*"], active: false })];
    const deps = makeDeps();
    const ev = await event();
    const deliveries = await publish(deps, ev.id);

    expect(deliveries.map((d) => d.endpointId).sort()).toEqual([subscribed.id, wildcard.id].sort());
    expect(deliveries.some((d) => [other.id, off.id].includes(d.endpointId))).toBe(false);
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("PUBLISHED");
    expect(queued.filter((q) => deliveries.some((d) => d.id === q.id))).toHaveLength(2); // one job per delivery
    for (const d of deliveries) expect((await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } })).bullJobId).toBe(`job_${d.id}_0`);
    for (const e of [subscribed, wildcard, other, off]) await db.webhookEndpoint.update({ where: { id: e.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("sends journals and shop costs only to endpoints that name them, never through the wildcard", async () => {
    const [wildcard, named, both] = [await endpoint({ events: ["*"] }), await endpoint({ events: ["journal.created"] }), await endpoint({ events: ["*", "journal.created", "replenishment.shipped"] })];
    const deps = makeDeps();
    const journal = await publish(deps, (await event("journal.created")).id);
    expect(journal.map((d) => d.endpointId).sort()).toEqual([named.id, both.id].sort());
    const costs = await publish(deps, (await event("replenishment.shipped")).id);
    expect(costs.map((d) => d.endpointId)).toEqual([both.id]);
    const shipped = await publish(deps, (await event("order.shipped")).id);
    expect(shipped.map((d) => d.endpointId).sort()).toEqual([wildcard.id, both.id].sort());
    for (const e of [wildcard, named, both]) await db.webhookEndpoint.update({ where: { id: e.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("never creates a delivery twice, even with several pollers running at once", async () => {
    const hook = await endpoint({ events: ["integration.ping"] });
    const deps = makeDeps({ batchSize: 3 });
    const events = await Promise.all(Array.from({ length: 8 }, () => event()));
    const ids = events.map((e) => e.id);

    await Promise.all([pollOutbox(deps, "w1"), pollOutbox(deps, "w2"), pollOutbox(deps, "w3")]);
    for (let i = 0; i < 4; i++) await pollOutbox(deps, "w1");

    const deliveries = await db.webhookDelivery.findMany({ where: { outboxEventId: { in: ids }, endpointId: hook.id } });
    expect(deliveries).toHaveLength(8);
    expect(new Set(deliveries.map((d) => d.outboxEventId)).size).toBe(8);
    expect(await db.outboxEvent.count({ where: { id: { in: ids }, status: "PUBLISHED" } })).toBe(8);
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });
});

describe("delivery", () => {
  it("sends a signed JSON envelope with the event headers and the endpoint's own headers, and records the attempt", async () => {
    const hook = await endpoint({ headers: { "X-Partner-Key": "partner-secret-123" } });
    const deps = makeDeps();
    const ev = await event();
    const [delivery] = await publish(deps, ev.id);

    expect(await deliver(deps, delivery!.id)).toBe("succeeded");
    expect(seen).toHaveLength(1);
    const request = seen[0]!;
    expect(request.headers["x-wms-event"]).toBe("integration.ping");
    expect(request.headers["x-wms-event-id"]).toBe(ev.id);
    expect(request.headers["x-wms-delivery"]).toBe(delivery!.id);
    expect(request.headers["x-wms-attempt"]).toBe("1");
    expect(request.headers["x-partner-key"]).toBe("partner-secret-123");
    expect(request.headers["content-type"]).toBe("application/json");
    expect(verifyWebhookSignature(SECRET, String(request.headers["x-wms-signature"]), request.body)).toBe(true);
    expect(String(request.headers["x-wms-signature"]).split(",")[0]).toBe(`t=${request.headers["x-wms-timestamp"]}`);
    expect(JSON.parse(request.body)).toMatchObject({ id: ev.id, type: "integration.ping", version: 1, correlationId: "TEST-1", aggregate: { type: "Test" }, data: { hello: "world", n: 1 } });

    const done = await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id }, include: { attempts: true } });
    expect(done).toMatchObject({ status: "SUCCEEDED", attemptCount: 1, lastHttpStatus: 200 });
    expect(done.attempts).toHaveLength(1);
    expect(done.attempts[0]).toMatchObject({ attemptNo: 1, success: true, httpStatus: 200, responseSnippet: "ok" });
    expect(await deliver(deps, delivery!.id)).toBe("skipped"); // a delivered event is never sent again
    expect(seen).toHaveLength(1);
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("retries with exponential back-off, gives up into the dead-letter queue, and a replay delivers it", async () => {
    const hook = await endpoint({ maxAttempts: 3 });
    const deps = makeDeps();
    const ev = await event();
    const [delivery] = await publish(deps, ev.id);
    respond = () => ({ status: 503 });

    expect(await deliver(deps, delivery!.id)).toBe("retry");
    let row = await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } });
    expect(row).toMatchObject({ status: "RETRYING", attemptCount: 1, lastHttpStatus: 503, lastError: "HTTP 503" });
    expect(row.nextAttemptAt!.getTime() - row.lastAttemptAt!.getTime()).toBeGreaterThanOrEqual(4_900);
    expect(queued.at(-1)).toMatchObject({ id: delivery!.id, attempt: 1, delay: 5_000 }); // base × 2⁰

    expect(await deliver(deps, delivery!.id)).toBe("skipped"); // not due yet
    skew += 7_000;
    expect(await deliver(deps, delivery!.id)).toBe("retry");
    expect(queued.at(-1)).toMatchObject({ attempt: 2, delay: 10_000 }); // base × 2¹
    skew += 15_000;
    expect(await deliver(deps, delivery!.id)).toBe("dead");

    row = await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id }, include: { attempts: { orderBy: { attemptNo: "asc" } } } as never });
    expect(row).toMatchObject({ status: "DEAD", attemptCount: 3, nextAttemptAt: null });
    expect(row.deadLetterReason).toContain("Gave up after 3 attempts");
    expect(row.deadLetteredAt).not.toBeNull();
    expect((row as unknown as { attempts: { attemptNo: number; success: boolean }[] }).attempts.map((a) => [a.attemptNo, a.success])).toEqual([[1, false], [2, false], [3, false]]);
    expect((await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).consecutiveFailures).toBe(3);

    // The receiver is fixed; an operator replays the dead letter.
    respond = () => ({ status: 200 });
    await expect(replayDelivery(admin, randomUUID())).rejects.toMatchObject({ code: "invalidState" });
    await replayDelivery(manager, delivery!.id);
    row = await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } });
    expect(row).toMatchObject({ status: "PENDING", attemptCount: 3, maxAttempts: 6, deadLetteredAt: null, replayedById: manager.id });
    expect(await deliver(deps, delivery!.id)).toBe("succeeded");
    const attempts = await db.webhookDeliveryAttempt.findMany({ where: { deliveryId: delivery!.id }, orderBy: { attemptNo: "asc" } });
    expect(attempts.map((a) => a.attemptNo)).toEqual([1, 2, 3, 4]); // history kept, numbering continues
    expect((await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).consecutiveFailures).toBe(0);
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("treats 410 Gone as final and times out a receiver that does not answer", async () => {
    const hook = await endpoint({ maxAttempts: 5, timeoutMs: 300 });
    const deps = makeDeps();
    const [gone] = await publish(deps, (await event()).id);
    respond = () => ({ status: 410 });
    expect(await deliver(deps, gone!.id)).toBe("dead");
    expect((await db.webhookDelivery.findUniqueOrThrow({ where: { id: gone!.id } })).deadLetterReason).toContain("410");

    const [slow] = await publish(deps, (await event()).id);
    respond = () => ({ status: 200, delayMs: 1_500 });
    expect(await deliver(deps, slow!.id)).toBe("retry");
    const attempt = await db.webhookDeliveryAttempt.findFirstOrThrow({ where: { deliveryId: slow!.id } });
    expect(attempt.success).toBe(false);
    expect(attempt.httpStatus).toBeNull();
    expect(attempt.error).toMatch(/timeout/i);
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("switches an endpoint off after too many failures in a row, holds its deliveries, and releases them when it is switched back on", async () => {
    const hook = await endpoint({ maxAttempts: 10 });
    const deps = makeDeps({ breakerThreshold: 2, overdueMs: 0 });
    const [first] = await publish(deps, (await event()).id);
    const [second] = await publish(deps, (await event()).id);
    const [third] = await publish(deps, (await event()).id);
    respond = () => ({ status: 500 });

    await deliver(deps, first!.id);
    expect((await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).isActive).toBe(true);
    await deliver(deps, second!.id);
    const tripped = await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } });
    expect(tripped).toMatchObject({ isActive: false, consecutiveFailures: 2 });
    expect(tripped.disabledAt).not.toBeNull();
    expect(tripped.disabledReason).toContain("2 failed deliveries in a row");

    // An event published AFTER the switch-off still gets a delivery for this endpoint — held, not queued, not lost.
    const queuedBefore = queued.length;
    const missed = await event();
    const heldRows = (await publish(deps, missed.id, true)).filter((d) => d.endpointId === hook.id);
    expect(heldRows).toHaveLength(1);
    expect(heldRows[0]).toMatchObject({ status: "PENDING", attemptCount: 0, nextAttemptAt: null, bullJobId: null });
    expect(queued.slice(queuedBefore).some((q) => q.id === heldRows[0]!.id)).toBe(false);

    // A held delivery is not lost and not counted against its attempts.
    expect(await deliver(deps, third!.id)).toBe("paused");
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: third!.id } })).toMatchObject({ status: "PENDING", attemptCount: 0, nextAttemptAt: null });
    expect(await requeueOverdue(deps)).toBe(0); // nothing is queued for a switched-off endpoint

    respond = () => ({ status: 200 });
    await expect(setEndpointActive(manager, hook.id, true)).rejects.toMatchObject({ code: "forbidden" }); // administrators only
    await setEndpointActive(admin, hook.id, true);
    expect(await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).toMatchObject({ isActive: true, disabledAt: null, consecutiveFailures: 0 });
    skew += 5_000;
    expect(await requeueOverdue(deps)).toBeGreaterThanOrEqual(1);
    expect(queued.some((q) => q.id === third!.id)).toBe(true);
    expect(await deliver(deps, third!.id)).toBe("succeeded");
    expect(queued.some((q) => q.id === heldRows[0]!.id)).toBe(true); // the one published during the pause is released too
    expect(await deliver(deps, heldRows[0]!.id)).toBe("succeeded");
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("refuses to call private addresses unless explicitly allowed (a name or address that resolves inside the network)", async () => {
    const hook = await endpoint({ maxAttempts: 4 });
    const strict = makeDeps({ allowPrivateNetworks: false });
    const [delivery] = await publish(strict, (await event()).id);
    expect(await deliver(strict, delivery!.id)).toBe("retry");
    const attempt = await db.webhookDeliveryAttempt.findFirstOrThrow({ where: { deliveryId: delivery!.id } });
    expect(attempt.error).toMatch(/blocked|EBLOCKED/i);
    expect(seen).toHaveLength(0); // the receiver never saw a request
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("replays every dead letter of an endpoint in one go", async () => {
    const hook = await endpoint({ maxAttempts: 1 });
    const deps = makeDeps();
    respond = () => ({ status: 500 });
    const dead: string[] = [];
    for (let i = 0; i < 3; i++) {
      const [d] = await publish(deps, (await event()).id);
      expect(await deliver(deps, d!.id)).toBe("dead");
      dead.push(d!.id);
    }
    expect(await replayDeadLetters(manager, hook.id)).toBe(3);
    expect(await db.webhookDelivery.count({ where: { id: { in: dead }, status: "PENDING" } })).toBe(3);
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });
});

describe("review regressions", () => {
  it("discards the late result of an attempt whose delivery was already taken over", async () => {
    const hook = await endpoint({ maxAttempts: 5, timeoutMs: 3_000 });
    const deps = makeDeps();
    const [delivery] = await publish(deps, (await event()).id);
    respond = () => ({ status: 200, delayMs: 600 });

    const running = deliver(deps, delivery!.id);
    await new Promise((resolve) => setTimeout(resolve, 250));
    // While the request is still in the air, the sweep decides the attempt was lost and hands the delivery on.
    await db.webhookDelivery.update({ where: { id: delivery!.id }, data: { status: "RETRYING", attemptCount: 2, nextAttemptAt: new Date(Date.now() + 60_000) } });
    expect(await running).toBe("skipped");

    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } })).toMatchObject({ status: "RETRYING", attemptCount: 2 }); // the late "200 OK" did not overwrite it
    expect((await db.webhookEndpoint.findUniqueOrThrow({ where: { id: hook.id } })).lastSuccessAt).toBeNull();
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("lets only people of the event's warehouse replay a dead delivery", async () => {
    const hook = await endpoint({ maxAttempts: 1 });
    const deps = makeDeps();
    const home = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    const elsewhere = await db.warehouse.findFirstOrThrow({ where: { isActive: true, id: { not: home.id } } });
    const eventId = await enqueueEvent(db, { aggregateType: "Test", aggregateId: randomUUID(), eventType: "integration.ping", dedupeKey: `ping:${randomUUID()}`, warehouseId: home.id, payload: { n: 1 } });
    const [delivery] = await publish(deps, eventId);
    respond = () => ({ status: 500 });
    expect(await deliver(deps, delivery!.id)).toBe("dead");

    const outsider: Actor = { ...manager, allWarehouses: false, warehouseIds: [elsewhere.id] };
    await expect(replayDelivery(outsider, delivery!.id)).rejects.toMatchObject({ code: "forbidden" });
    expect(await replayDeadLetters(outsider, hook.id)).toBe(0); // the bulk replay does not even see it
    expect((await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } })).status).toBe("DEAD");

    const insider: Actor = { ...manager, allWarehouses: false, warehouseIds: [home.id] };
    await replayDelivery(insider, delivery!.id);
    expect((await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } })).status).toBe("PENDING");
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });
});

describe("self-healing", () => {
  it("releases an event and a delivery that a crashed process was holding", async () => {
    const hook = await endpoint({ maxAttempts: 5 });
    const deps = makeDeps({ staleLockMs: 1_000, staleInFlightMs: 1_000 });
    const [delivery] = await publish(deps, (await event()).id);
    const abandoned = await event();

    const longAgo = new Date(Date.now() - 3_600_000);
    await db.outboxEvent.update({ where: { id: abandoned.id }, data: { status: "PROCESSING", lockedAt: longAgo, lockedBy: "dead-worker" } });
    await db.webhookDelivery.update({ where: { id: delivery!.id }, data: { status: "IN_FLIGHT", lastAttemptAt: longAgo } });

    const released = await recoverStale(deps);
    expect(released.events).toBeGreaterThanOrEqual(1);
    expect(released.deliveries).toBeGreaterThanOrEqual(1);
    expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: abandoned.id } })).toMatchObject({ status: "PENDING", lockedBy: null });
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: delivery!.id } })).toMatchObject({ status: "RETRYING", attemptCount: 1 }); // the lost attempt counts
    await db.outboxEvent.update({ where: { id: abandoned.id }, data: { status: "PUBLISHED" } });
    await db.webhookEndpoint.update({ where: { id: hook.id }, data: { isActive: false, disabledAt: new Date() } });
  });

  it("leaves a fresh lock alone", async () => {
    const deps = makeDeps();
    const busy = await event();
    await db.outboxEvent.update({ where: { id: busy.id }, data: { status: "PROCESSING", lockedAt: new Date(), lockedBy: "alive-worker" } });
    await recoverStale(deps);
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: busy.id } })).status).toBe("PROCESSING");
    await db.outboxEvent.update({ where: { id: busy.id }, data: { status: "PUBLISHED" } });
  });
});
