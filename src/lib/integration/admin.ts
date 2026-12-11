import { randomUUID } from "node:crypto";

import { Prisma, type IntegrationSystem } from "@/generated/prisma/client";

import { decryptSecret, encryptSecret, generateApiKey, generateWebhookSecret } from "../crypto";
import { getDb } from "../db";
import { auditAs, DomainError, requireBusinessUnit, requireCan, requireWarehouse, type Actor } from "../domain";
import { getEnv } from "../env";

import { ALL_EVENTS, isApiScope, isEventType } from "./catalog";
import { encodeHeaders, validateHeaders } from "./headers";
import { enqueueDelivery } from "./queue";
import { validateWebhookUrl } from "./ssrf";

/**
 * Administration of the Integration Hub: API keys (who may call us), webhook endpoints (whom we call) and the dead-letter
 * queue. Keys and endpoints need `integrations.manage` (super administrators); looking at deliveries and replaying
 * failed ones needs `integrations.monitor` (managers too). Secrets are returned ONCE, at creation or rotation, and
 * never stored in the clear (API keys only as a hash; signing secrets and extra headers encrypted).
 *
 * Every key and endpoint belongs to ONE business unit, chosen at creation and never changed: a key reads and writes only
 * that unit's data, an endpoint receives only that unit's events (each unit is its own company with its own systems).
 */

const SYSTEMS: readonly IntegrationSystem[] = ["ERP", "ACCOUNTING", "MARKETPLACE", "TMS"];
const MAX_NAME = 120;

/** The unit a new key or endpoint is created for: one the administrator may use, and switched on. */
async function unitFor(tx: Prisma.TransactionClient, actor: Actor, businessUnitId: string | undefined): Promise<string> {
  if (!businessUnitId) throw new DomainError("businessUnitRequired");
  requireBusinessUnit(actor, businessUnitId);
  const unit = await tx.businessUnit.findFirst({ where: { id: businessUnitId, isActive: true }, select: { id: true } });
  if (!unit) throw new DomainError("businessUnitRequired");
  return unit.id;
}

const cleanName = (value: string): string => {
  const name = value.trim();
  if (!name || name.length > MAX_NAME) throw new DomainError("integrationNameInvalid", { max: MAX_NAME });
  return name;
};

function cleanScopes(scopes: readonly string[]): string[] {
  const unique = [...new Set(scopes)];
  if (unique.length === 0 || unique.some((s) => !isApiScope(s))) throw new DomainError("integrationScopesInvalid");
  return unique.sort();
}

function cleanSystem(system: string): IntegrationSystem {
  if (!(SYSTEMS as readonly string[]).includes(system)) throw new DomainError("integrationSystemInvalid");
  return system as IntegrationSystem;
}

// ── API keys ─────────────────────────────────────────────────────────────────

export interface ApiKeyInput {
  name: string;
  system: string;
  scopes: string[];
  rateLimitPerMinute: number;
  expiresAt: Date | null;
  /** Sales channel codes the key is limited to; empty or omitted = every channel (of the key's unit). */
  allowedChannels?: string[];
  /** Required on create; a key never changes unit. */
  businessUnitId?: string;
}

/** Every channel a key is limited to must be a channel of the key's unit. */
async function checkChannelsOfUnit(tx: Prisma.TransactionClient, businessUnitId: string, channels: string[]): Promise<void> {
  if (channels.length === 0) return;
  const found = await tx.salesChannel.count({ where: { businessUnitId, code: { in: channels } } });
  if (found !== channels.length) throw new DomainError("integrationChannelsInvalid");
}

function checkKeyLimits(input: Pick<ApiKeyInput, "rateLimitPerMinute" | "expiresAt">, expiryChanged = true): void {
  if (!Number.isInteger(input.rateLimitPerMinute) || input.rateLimitPerMinute < 1 || input.rateLimitPerMinute > 100_000) throw new DomainError("integrationRateInvalid", { max: 100_000 });
  // An existing expiry that has already passed may stay as it is (so an expired key can still be renamed or switched off).
  if (expiryChanged && input.expiresAt && !(input.expiresAt.getTime() > Date.now())) throw new DomainError("integrationExpiryPast");
}

function cleanChannels(channels: readonly string[] | undefined): string[] {
  const unique = [...new Set((channels ?? []).map((c) => c.trim()).filter(Boolean))];
  if (unique.length > 50 || unique.some((c) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c))) throw new DomainError("integrationChannelsInvalid");
  return unique.sort();
}

/** Create a key. The full secret is in the result and nowhere else: show it once. */
export async function createApiKey(actor: Actor, input: ApiKeyInput): Promise<{ id: string; key: string; keyPrefix: string }> {
  requireCan(actor, "integrations.manage");
  const name = cleanName(input.name);
  const system = cleanSystem(input.system);
  const scopes = cleanScopes(input.scopes);
  checkKeyLimits(input);
  const allowedChannels = cleanChannels(input.allowedChannels);

  return getDb().$transaction(async (tx) => {
    const businessUnitId = await unitFor(tx, actor, input.businessUnitId);
    await checkChannelsOfUnit(tx, businessUnitId, allowedChannels);
    const generated = generateApiKey();
    const row = await tx.apiKey.create({
      data: { name, system, businessUnitId, scopes, allowedChannels, keyPrefix: generated.keyPrefix, keyHash: generated.keyHash, rateLimitPerMinute: input.rateLimitPerMinute, expiresAt: input.expiresAt, createdById: actor.id },
      select: { id: true },
    });
    await auditAs(tx, actor, { action: "apikey.create", entityType: "ApiKey", entityId: row.id, after: { name, system, businessUnitId, scopes, keyPrefix: generated.keyPrefix, rateLimitPerMinute: input.rateLimitPerMinute } });
    return { id: row.id, key: generated.key, keyPrefix: generated.keyPrefix };
  });
}

export async function updateApiKey(actor: Actor, id: string, input: Omit<ApiKeyInput, "system"> & { isActive: boolean }): Promise<void> {
  requireCan(actor, "integrations.manage");
  const name = cleanName(input.name);
  const scopes = cleanScopes(input.scopes);
  const channels = input.allowedChannels === undefined ? undefined : cleanChannels(input.allowedChannels);
  await getDb().$transaction(async (tx) => {
    const before = await tx.apiKey.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    requireBusinessUnit(actor, before.businessUnitId);
    if (before.revokedAt) throw new DomainError("integrationKeyRevoked");
    checkKeyLimits(input, input.expiresAt?.getTime() !== before.expiresAt?.getTime());
    if (channels) await checkChannelsOfUnit(tx, before.businessUnitId, channels);
    await tx.apiKey.update({ where: { id }, data: { name, scopes, ...(channels ? { allowedChannels: channels } : {}), rateLimitPerMinute: input.rateLimitPerMinute, expiresAt: input.expiresAt, isActive: input.isActive } });
    await auditAs(tx, actor, {
      action: "apikey.update", entityType: "ApiKey", entityId: id,
      before: { name: before.name, scopes: before.scopes, channels: before.allowedChannels, isActive: before.isActive, rateLimitPerMinute: before.rateLimitPerMinute },
      after: { name, scopes, channels: channels ?? before.allowedChannels, isActive: input.isActive, rateLimitPerMinute: input.rateLimitPerMinute },
    });
  });
}

/** Issue a new secret for the same key record; the old secret stops working at once. */
export async function rotateApiKey(actor: Actor, id: string): Promise<{ key: string; keyPrefix: string }> {
  requireCan(actor, "integrations.manage");
  return getDb().$transaction(async (tx) => {
    const before = await tx.apiKey.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    if (before.revokedAt) throw new DomainError("integrationKeyRevoked");
    const generated = generateApiKey();
    await tx.apiKey.update({ where: { id }, data: { keyPrefix: generated.keyPrefix, keyHash: generated.keyHash, lastUsedAt: null, lastUsedIp: null } });
    await auditAs(tx, actor, { action: "apikey.rotate", entityType: "ApiKey", entityId: id, before: { keyPrefix: before.keyPrefix }, after: { keyPrefix: generated.keyPrefix } });
    return { key: generated.key, keyPrefix: generated.keyPrefix };
  });
}

/** Revoking is final: the record stays for the audit trail but can never be used or re-activated. */
export async function revokeApiKey(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "integrations.manage");
  await getDb().$transaction(async (tx) => {
    const before = await tx.apiKey.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    if (before.revokedAt) return;
    await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date(), isActive: false } });
    await auditAs(tx, actor, { action: "apikey.revoke", entityType: "ApiKey", entityId: id, before: { name: before.name, keyPrefix: before.keyPrefix } });
  });
}

// ── webhook endpoints ────────────────────────────────────────────────────────

export interface EndpointInput {
  name: string;
  system: string;
  url: string;
  subscribedEvents: string[];
  timeoutMs: number;
  maxAttempts: number;
  /** Extra headers to send; `undefined` keeps what is stored on update. */
  headers?: Record<string, string>;
  /** Required on create; an endpoint never changes unit. */
  businessUnitId?: string;
}

function cleanEndpoint(input: EndpointInput) {
  const name = cleanName(input.name);
  const system = cleanSystem(input.system);
  const checked = validateWebhookUrl(input.url, { allowPrivateNetworks: getEnv().WEBHOOK_ALLOW_PRIVATE_NETWORKS });
  if (!checked.ok) throw new DomainError(checked.problem);
  const events = [...new Set(input.subscribedEvents)];
  if (events.length === 0 || events.some((e) => e !== ALL_EVENTS && !isEventType(e))) throw new DomainError("integrationEventsInvalid");
  if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 60_000) throw new DomainError("integrationTimeoutInvalid");
  if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 25) throw new DomainError("integrationAttemptsInvalid");
  if (input.headers) {
    const problem = validateHeaders(input.headers);
    if (problem) throw new DomainError(problem);
  }
  return { name, system, url: checked.url.toString(), events: events.sort(), timeoutMs: input.timeoutMs, maxAttempts: input.maxAttempts };
}

/** Create an endpoint (inactive until the administrator switches it on). The signing secret is returned once. */
export async function createEndpoint(actor: Actor, input: EndpointInput): Promise<{ id: string; secret: string }> {
  requireCan(actor, "integrations.manage");
  const clean = cleanEndpoint(input);
  return getDb().$transaction(async (tx) => {
    const businessUnitId = await unitFor(tx, actor, input.businessUnitId);
    const secret = generateWebhookSecret();
    const row = await tx.webhookEndpoint.create({
      data: {
        businessUnitId,
        name: clean.name, system: clean.system, url: clean.url, subscribedEvents: clean.events, timeoutMs: clean.timeoutMs, maxAttempts: clean.maxAttempts,
        signingSecretEnc: encryptSecret(secret), headers: encodeHeaders(input.headers ?? {}) ?? undefined,
        isActive: false, disabledAt: new Date(), disabledReason: "Created inactive: switch it on when the receiver is ready", createdById: actor.id,
      },
      select: { id: true },
    });
    await auditAs(tx, actor, { action: "webhook.create", entityType: "WebhookEndpoint", entityId: row.id, after: { name: clean.name, system: clean.system, businessUnitId, url: clean.url, events: clean.events } });
    return { id: row.id, secret };
  });
}

export async function updateEndpoint(actor: Actor, id: string, input: EndpointInput): Promise<void> {
  requireCan(actor, "integrations.manage");
  const clean = cleanEndpoint(input);
  await getDb().$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    requireBusinessUnit(actor, before.businessUnitId);
    await tx.webhookEndpoint.update({
      where: { id },
      data: {
        name: clean.name, system: clean.system, url: clean.url, subscribedEvents: clean.events, timeoutMs: clean.timeoutMs, maxAttempts: clean.maxAttempts,
        // A Json column is cleared with DbNull, not null.
        ...(input.headers !== undefined ? { headers: encodeHeaders(input.headers) ?? Prisma.DbNull } : {}),
      },
    });
    await auditAs(tx, actor, {
      action: "webhook.update", entityType: "WebhookEndpoint", entityId: id,
      before: { name: before.name, url: before.url, events: before.subscribedEvents }, after: { name: clean.name, url: clean.url, events: clean.events, headersChanged: input.headers !== undefined },
    });
  });
}

/** A new signing secret (the old one stops signing immediately; tell the receiver first). Shown once. */
export async function rotateEndpointSecret(actor: Actor, id: string): Promise<{ secret: string }> {
  requireCan(actor, "integrations.manage");
  return getDb().$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!before) throw new DomainError("notFound");
    const secret = generateWebhookSecret();
    await tx.webhookEndpoint.update({ where: { id }, data: { signingSecretEnc: encryptSecret(secret) } });
    await auditAs(tx, actor, { action: "webhook.rotate_secret", entityType: "WebhookEndpoint", entityId: id, after: { name: before.name } });
    return { secret };
  });
}

/** Switch an endpoint on or off. Switching on clears the circuit breaker and releases the deliveries it was holding. */
export async function setEndpointActive(actor: Actor, id: string, active: boolean): Promise<void> {
  requireCan(actor, "integrations.manage");
  await getDb().$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    if (active) {
      const checked = validateWebhookUrl(before.url, { allowPrivateNetworks: getEnv().WEBHOOK_ALLOW_PRIVATE_NETWORKS });
      if (!checked.ok) throw new DomainError(checked.problem);
    }
    await tx.webhookEndpoint.update({
      where: { id },
      data: active
        ? { isActive: true, disabledAt: null, disabledReason: null, consecutiveFailures: 0 }
        : { isActive: false, disabledAt: new Date(), disabledReason: `Switched off by ${actor.email ?? "an administrator"}` },
    });
    await auditAs(tx, actor, { action: active ? "webhook.enable" : "webhook.disable", entityType: "WebhookEndpoint", entityId: id, before: { isActive: before.isActive }, after: { isActive: active } });
  });
}

/**
 * Send a test event to one endpoint right now (whatever it subscribes to). The event is created already published,
 * so the poller leaves it alone, and one delivery is queued for this endpoint only.
 */
export async function pingEndpoint(actor: Actor, id: string): Promise<{ deliveryId: string }> {
  requireCan(actor, "integrations.manage");
  const delivery = await getDb().$transaction(async (tx) => {
    const endpoint = await tx.webhookEndpoint.findUnique({ where: { id } });
    if (!endpoint) throw new DomainError("notFound");
    if (!endpoint.isActive || endpoint.disabledAt) throw new DomainError("integrationEndpointOff");
    const now = new Date();
    const event = await tx.outboxEvent.create({
      data: {
        aggregateType: "WebhookEndpoint", aggregateId: endpoint.id, eventType: "integration.ping", status: "PUBLISHED", publishedAt: now,
        dedupeKey: `integration.ping:${endpoint.id}:${randomUUID()}`, correlationId: endpoint.name,
        payload: { message: "Test event from the WMS Integration Hub", endpoint: endpoint.name, sentBy: actor.email ?? null },
      },
      select: { id: true },
    });
    const created = await tx.webhookDelivery.create({ data: { outboxEventId: event.id, endpointId: endpoint.id, maxAttempts: 1, nextAttemptAt: now }, select: { id: true } });
    await auditAs(tx, actor, { action: "webhook.ping", entityType: "WebhookEndpoint", entityId: endpoint.id, after: { deliveryId: created.id } });
    return created;
  });
  await queueSafely(delivery.id, 0);
  return { deliveryId: delivery.id };
}

/** The signing secret in the clear — only for the receiver-side test helpers; never shown after creation. */
export function revealSigningSecret(signingSecretEnc: string): string {
  return decryptSecret(signingSecretEnc);
}

// ── dead-letter queue ────────────────────────────────────────────────────────

async function queueSafely(deliveryId: string, attemptCount: number): Promise<void> {
  try {
    const jobId = await enqueueDelivery(deliveryId, attemptCount, 0);
    await getDb().webhookDelivery.update({ where: { id: deliveryId }, data: { bullJobId: jobId } });
  } catch {
    // Redis is down: the worker's sweep queues the delivery as soon as it is reachable again.
  }
}

/** Replay one dead delivery from scratch (new attempt counter, same event, same endpoint). */
export async function replayDelivery(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "integrations.monitor");
  await getDb().$transaction(async (tx) => {
    // A delivery carries the data of one warehouse's event: only people of that warehouse may replay it.
    const owner = await tx.webhookDelivery.findUnique({ where: { id }, select: { outboxEvent: { select: { warehouseId: true } } } });
    if (owner?.outboxEvent.warehouseId) requireWarehouse(actor, owner.outboxEvent.warehouseId);
    const changed = await tx.webhookDelivery.updateMany({
      where: { id, status: "DEAD" },
      data: { status: "PENDING", attemptCount: 0, nextAttemptAt: new Date(), deadLetteredAt: null, deadLetterReason: null, lastError: null, lastHttpStatus: null, bullJobId: null, replayedAt: new Date(), replayedById: actor.id },
    });
    if (changed.count !== 1) throw new DomainError("invalidState");
    // The attempt history stays; numbering continues so the unique (delivery, attempt) pair never collides.
    // A replay gets a fresh budget of the endpoint's own maximum, on top of the attempts already made.
    const last = await tx.webhookDeliveryAttempt.aggregate({ where: { deliveryId: id }, _max: { attemptNo: true } });
    const budget = await tx.webhookDelivery.findUniqueOrThrow({ where: { id }, select: { endpoint: { select: { maxAttempts: true } } } });
    const made = last._max.attemptNo ?? 0;
    await tx.webhookDelivery.update({ where: { id }, data: { attemptCount: made, maxAttempts: made + budget.endpoint.maxAttempts } });
    await auditAs(tx, actor, { action: "delivery.replay", entityType: "WebhookDelivery", entityId: id });
  });
  const fresh = await getDb().webhookDelivery.findUnique({ where: { id }, select: { attemptCount: true } });
  await queueSafely(id, fresh?.attemptCount ?? 0);
}

/** Replay every dead delivery (optionally of one endpoint), up to a cap. Returns how many were queued. */
export async function replayDeadLetters(actor: Actor, endpointId?: string, limit = 200): Promise<number> {
  requireCan(actor, "integrations.monitor");
  const dead = await getDb().webhookDelivery.findMany({
    where: {
      status: "DEAD",
      ...(endpointId ? { endpointId } : {}),
      ...(actor.allWarehouses ? {} : { outboxEvent: { OR: [{ warehouseId: null }, { warehouseId: { in: [...actor.warehouseIds] } }] } }),
    },
    select: { id: true },
    orderBy: { deadLetteredAt: "asc" },
    take: Math.min(limit, 500),
  });
  let queued = 0;
  for (const { id } of dead) {
    try {
      await replayDelivery(actor, id);
      queued++;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  return queued;
}
