import "server-only";

import { compare, hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";

import { writeAuditSafely } from "../audit";
import { getDb } from "../db";
import { isRoleName, type RoleName } from "../rbac/permissions";

import { Gate } from "./gate";
import { isLocked, nextFailureState, normaliseEmail } from "./policy";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: RoleName;
  locale: "en" | "tet" | "pt" | "id";
  theme: "LIGHT" | "DARK" | "SYSTEM";
  /**
   * True = every active warehouse of every unit; `warehouseIds` is then informational. Only a user who may see every
   * business unit can hold it: a user limited to some units gets the warehouses of those units listed instead.
   */
  allWarehouses: boolean;
  /** Active warehouses the user may use, already limited to the business units they may see. */
  warehouseIds: string[];
  /** True = every business unit of the group (group mode available); `businessUnitIds` is then informational. */
  allBusinessUnits: boolean;
  /** Active business units the user may see. */
  businessUnitIds: string[];
  defaultWarehouseId: string | null;
  mustChangePassword: boolean;
  /**
   * Fingerprint of the stored password hash. It rides in the token; when the password changes (self-service or an
   * administrator's reset) the fingerprint changes and every older token is refused at its next revalidation.
   */
  credential: string;
}

/** Short, non-reversible stamp of a password hash (the hash itself never goes into a token). */
export const credentialStamp = (passwordHash: string): string => createHash("sha256").update(`wms.credential:${passwordHash}`).digest("hex").slice(0, 16);

export type AuthResult =
  | { status: "ok"; user: SessionUser }
  | { status: "invalid" | "locked" | "disabled" };

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Every unknown-email attempt still pays for one bcrypt comparison, so response
 * time does not reveal whether an address is registered.
 */
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hash(randomUUID(), 12));

/** Load the current snapshot of a user for a session; null if missing or deactivated. */
export async function loadSessionUser(userId: string): Promise<SessionUser | null> {
  const db = getDb();
  const user = await db.user.findUnique({
    where: { id: userId },
    include: {
      warehouseAccess: { select: { warehouseId: true, warehouse: { select: { isActive: true, businessUnitId: true } } } },
      businessUnitAccess: { select: { businessUnitId: true, businessUnit: { select: { isActive: true } } } },
    },
  });
  if (!user || !user.isActive || !isRoleName(user.role)) return null;

  const access = await effectiveAccess(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    locale: user.locale,
    theme: user.theme,
    ...access,
    defaultWarehouseId: user.defaultWarehouseId,
    mustChangePassword: user.mustChangePassword,
    credential: credentialStamp(user.passwordHash),
  };
}

interface AccessSource {
  allWarehouses: boolean;
  allBusinessUnits: boolean;
  warehouseAccess: { warehouseId: string; warehouse: { isActive: boolean; businessUnitId: string } }[];
  businessUnitAccess: { businessUnitId: string; businessUnit: { isActive: boolean } }[];
}

/**
 * What a user may actually reach: the warehouses granted to them, but only inside the business units granted to them.
 * "All warehouses" without "all units" becomes the explicit list of the warehouses of their units, so every existing
 * warehouse check (which trusts `allWarehouses`) also keeps them inside their units.
 */
export async function effectiveAccess(
  user: AccessSource,
): Promise<Pick<SessionUser, "allWarehouses" | "warehouseIds" | "allBusinessUnits" | "businessUnitIds">> {
  const db = getDb();
  const businessUnitIds = user.allBusinessUnits
    ? (await db.businessUnit.findMany({ where: { isActive: true }, select: { id: true }, orderBy: { code: "asc" } })).map((u) => u.id)
    : user.businessUnitAccess.filter((a) => a.businessUnit.isActive).map((a) => a.businessUnitId);
  const units = new Set(businessUnitIds);

  if (user.allWarehouses && user.allBusinessUnits) {
    return { allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds };
  }
  const warehouseIds = user.allWarehouses
    ? (await db.warehouse.findMany({ where: { isActive: true, businessUnitId: { in: businessUnitIds } }, select: { id: true } })).map((w) => w.id)
    : user.warehouseAccess.filter((a) => a.warehouse.isActive && units.has(a.warehouse.businessUnitId)).map((a) => a.warehouseId);
  return { allWarehouses: false, warehouseIds, allBusinessUnits: user.allBusinessUnits, businessUnitIds };
}

/**
 * Claim one password attempt for this account BEFORE the (slow) password check.
 *
 * The row is locked for the length of this tiny transaction only, so concurrent requests are
 * counted one at a time: fifty parallel guesses cannot all read "0 failures" and each be
 * evaluated. The fifth claimed attempt sets the lock; every later request sees the lock and is
 * refused without its password being compared at all.
 */
export async function claimAttempt(userId: string, now: Date): Promise<{ wasLocked: boolean; lockedUntil: Date | null }> {
  return getDb().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ failedLoginCount: number; lockedUntil: Date | null }[]>`
      SELECT "failedLoginCount", "lockedUntil" FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) return { wasLocked: false, lockedUntil: null };
    if (isLocked(row.lockedUntil, now)) return { wasLocked: true, lockedUntil: row.lockedUntil };

    const state = nextFailureState(row.failedLoginCount, now);
    await tx.user.update({ where: { id: userId }, data: state });
    return { wasLocked: false, lockedUntil: state.lockedUntil };
  });
}

/** At most 4 password checks at once, 64 waiting; anything beyond is refused unevaluated. */
const signInGate = new Gate(4, 64);
let lastOverloadWarning = 0;

/**
 * Verify an email / password pair under the lockout policy and record the
 * outcome in the audit trail. Failure reasons are returned to the caller, but the
 * login screen shows ONE generic message for unknown email, wrong password and locked
 * account, so neither the message nor the response time reveals which addresses exist.
 *
 * Concurrency is bounded (see Gate): a flood of attempts degrades into refusals instead of starving
 * the server for everyone else.
 */
export async function authenticate(
  rawEmail: string,
  password: string,
  meta: RequestMeta = {},
  now: Date = new Date(),
): Promise<AuthResult> {
  const result = await signInGate.run(() => evaluate(rawEmail, password, meta, now));
  if (result) return result;

  if (Date.now() - lastOverloadWarning > 10_000) {
    lastOverloadWarning = Date.now();
    console.warn("[auth] sign-in queue is full; refusing attempts without evaluating them");
  }
  return { status: "invalid" };
}

async function evaluate(rawEmail: string, password: string, meta: RequestMeta, now: Date): Promise<AuthResult> {
  const db = getDb();
  const email = normaliseEmail(rawEmail);
  const base = { entityType: "User", userEmail: email, source: "UI" as const, ipAddress: meta.ip, userAgent: meta.userAgent };

  const user = await db.user.findUnique({ where: { email } });

  if (!user) {
    await compare(password, await getDummyHash());
    await writeAuditSafely({ ...base, action: "auth.login.failure", metadata: { reason: "unknown_email" } });
    return { status: "invalid" };
  }

  const actor = { ...base, entityId: user.id, userId: user.id, userRole: isRoleName(user.role) ? user.role : null };

  const claim = await claimAttempt(user.id, now);
  if (claim.wasLocked) {
    // Pay the same bcrypt cost as every other path so a locked account is not faster to refuse.
    await compare(password, await getDummyHash());
    await writeAuditSafely({ ...actor, action: "auth.login.blocked", metadata: { reason: "locked", until: claim.lockedUntil?.toISOString() } });
    return { status: "locked" };
  }

  if (!(await compare(password, user.passwordHash))) {
    await writeAuditSafely({
      ...actor,
      action: claim.lockedUntil ? "auth.account.locked" : "auth.login.failure",
      metadata: { reason: "bad_password" },
    });
    return { status: claim.lockedUntil ? "locked" : "invalid" };
  }

  // Password is right. A disabled account is reported only now, so the message
  // cannot be used to discover which addresses exist.
  if (!user.isActive) {
    await writeAuditSafely({ ...actor, action: "auth.login.blocked", metadata: { reason: "disabled" } });
    return { status: "disabled" };
  }

  // A correct password clears the counter, and also a lock that this very attempt just set (the 5th try).
  await db.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
  });

  const sessionUser = await loadSessionUser(user.id);
  if (!sessionUser) return { status: "disabled" };

  await writeAuditSafely({ ...actor, action: "auth.login.success", warehouseId: sessionUser.defaultWarehouseId });
  return { status: "ok", user: sessionUser };
}
