import type { IntegrationSystem } from "@/generated/prisma/client";

import { sha256Hex, verifyApiKey } from "../../crypto";
import { getDb } from "../../db";
import { isApiScope, type ApiScope } from "../catalog";

export interface ApiPrincipal {
  keyId: string;
  name: string;
  system: IntegrationSystem;
  /** The business unit the key belongs to: every read and write is limited to that unit's data. */
  businessUnitId: string;
  businessUnitCode: string;
  scopes: ApiScope[];
  /** Sales channel codes the key is limited to; empty = every channel. */
  channels: string[];
  rateLimitPerMinute: number;
}

/** May this key touch that channel? (A key with no restriction may touch all.) */
export function mayUseChannel(principal: Pick<ApiPrincipal, "channels">, channelCode: string): boolean {
  return principal.channels.length === 0 || principal.channels.includes(channelCode);
}

/** wms_<8 chars>_<43 chars> — the shape generateApiKey() produces. Anything else is rejected without a database call. */
const KEY_SHAPE = /^wms_[A-Za-z0-9_-]{8}_[A-Za-z0-9_-]{43}$/;
const PREFIX_LENGTH = 12;
const TOUCH_INTERVAL_MS = 60_000;

/** The key a request presents: `Authorization: Bearer <key>` (preferred) or `X-API-Key: <key>`. Never the URL. */
export function extractKey(authorization: string | null, xApiKey: string | null): string | null {
  const bearer = authorization && /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  const key = (bearer ? bearer[1] : xApiKey?.trim()) ?? null;
  return key && KEY_SHAPE.test(key) ? key : null;
}

/**
 * Identify the caller. Every failure (no key, malformed, unknown, wrong secret, revoked, expired, switched off) returns
 * null and the API answers the same 401, so the response never tells an attacker which part was wrong. The comparison
 * is done even for an unknown prefix, so the time taken does not reveal whether a prefix exists.
 */
export async function authenticateApiKey(key: string | null, ip: string | null): Promise<ApiPrincipal | null> {
  if (!key) return null;
  const db = getDb();
  const row = await db.apiKey.findUnique({ where: { keyPrefix: key.slice(0, PREFIX_LENGTH) }, include: { businessUnit: { select: { code: true, isActive: true } } } });
  const matches = verifyApiKey(key, row?.keyHash ?? sha256Hex("no such key"));
  if (!row || !matches) return null;

  const now = new Date();
  // A key of a unit that has been switched off is switched off with it.
  if (!row.isActive || !row.businessUnit.isActive || row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return null;

  // Bookkeeping at most once a minute per key, so a busy integration is not slowed by a write per request.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.apiKey.updateMany({
      where: { id: row.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } }] },
      data: { lastUsedAt: now, lastUsedIp: ip?.slice(0, 64) ?? null },
    });
  }
  return { keyId: row.id, name: row.name, system: row.system, businessUnitId: row.businessUnitId, businessUnitCode: row.businessUnit.code, scopes: row.scopes.filter(isApiScope), channels: row.allowedChannels, rateLimitPerMinute: row.rateLimitPerMinute };
}
