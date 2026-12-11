import { createHash } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";

import { getDb } from "../../db";
import { getEnv } from "../../env";

/**
 * Idempotency-Key support for POST requests. A caller that is unsure whether a request arrived (timeout, dropped
 * connection) repeats it with the SAME key and gets the SAME answer, and the operation happens once.
 *
 *   same key, same request, finished ........ the stored response is replayed (Idempotent-Replayed: true)
 *   same key, still running ................. 409 (try again shortly)
 *   same key, a DIFFERENT request ........... 422 (a key identifies one request, not a client)
 *
 * A request that crashed (5xx / exception) leaves no record, so a retry runs it again; a stuck lock expires on its own.
 */

export const KEY_SHAPE = /^[A-Za-z0-9_\-:.]{8,128}$/;
const LOCK_MS = 60_000;

export const hashRequest = (method: string, path: string, body: string): string => createHash("sha256").update(`${method}\n${path}\n${body}`).digest("hex");

export type IdempotencyStart =
  | { state: "proceed"; id: string }
  | { state: "replay"; status: number; body: unknown }
  | { state: "conflict" }
  | { state: "mismatch" };

export async function beginIdempotent(principal: string, key: string, scope: string, requestHash: string, now: Date = new Date()): Promise<IdempotencyStart> {
  const db = getDb();
  const expiresAt = new Date(now.getTime() + getEnv().IDEMPOTENCY_TTL_HOURS * 3_600_000);
  try {
    const row = await db.idempotencyLog.create({
      data: { principal, key, scope, requestHash, status: "IN_PROGRESS", lockedUntil: new Date(now.getTime() + LOCK_MS), expiresAt },
      select: { id: true },
    });
    return { state: "proceed", id: row.id };
  } catch (error) {
    if ((error as { code?: string }).code !== "P2002") throw error;
  }

  const existing = await db.idempotencyLog.findUnique({ where: { principal_key: { principal, key } } });
  if (!existing) return beginIdempotent(principal, key, scope, requestHash, now); // deleted in between: try again
  if (existing.expiresAt <= now) {
    // An expired key is as good as new.
    await db.idempotencyLog.deleteMany({ where: { id: existing.id, expiresAt: { lte: now } } });
    return beginIdempotent(principal, key, scope, requestHash, now);
  }
  if (existing.scope !== scope || existing.requestHash !== requestHash) return { state: "mismatch" };
  if (existing.status === "COMPLETED" && existing.responseStatus !== null) return { state: "replay", status: existing.responseStatus, body: existing.responseBody };

  // IN_PROGRESS: a live request holds it, unless that request died and its lock ran out.
  if (existing.lockedUntil && existing.lockedUntil > now) return { state: "conflict" };
  const taken = await db.idempotencyLog.updateMany({
    where: { id: existing.id, status: "IN_PROGRESS", OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
  });
  return taken.count === 1 ? { state: "proceed", id: existing.id } : { state: "conflict" };
}

export async function completeIdempotent(id: string, status: number, body: unknown): Promise<void> {
  await getDb().idempotencyLog.update({
    where: { id },
    data: { status: "COMPLETED", responseStatus: status, responseBody: body as Prisma.InputJsonValue, completedAt: new Date(), lockedUntil: null },
  });
}

/** The request failed in a way that should be retried from scratch: forget the key. */
export async function abandonIdempotent(id: string): Promise<void> {
  await getDb().idempotencyLog.deleteMany({ where: { id, status: "IN_PROGRESS" } });
}
