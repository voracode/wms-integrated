import "server-only";

import { compare, hash } from "bcryptjs";
import { randomInt } from "node:crypto";
import { z } from "zod";

import { Prisma, type Role } from "@/generated/prisma/client";

import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";
import { INTEGRATION_USER_EMAIL } from "../integration/api/system-actor";
import { claimAttempt } from "../auth/authenticate";
import { Gate } from "../auth/gate";
import { normaliseEmail, passwordProblem } from "../auth/policy";
import { pageWindow, type ListParams } from "../list-params";
import { ROLES } from "../rbac/permissions";

/**
 * User administration (SUPER_ADMIN only) and the signed-in user's own password change.
 *
 * Rules that the screens rely on and the tests pin down:
 *  • Only SUPER_ADMIN and FINANCE_AUDITOR may have "all warehouses"; everyone else needs at least one assigned warehouse,
 *    and the default warehouse must be one of them.
 *  • The email is the identity (audit rows snapshot it) and never changes after creation.
 *  • An administrator cannot change their own role, deactivate themselves or reset their own password here, and the last
 *    active SUPER_ADMIN can never be demoted or deactivated (serialised with an advisory lock, so two administrators
 *    cannot remove each other at the same time).
 *  • A new account and a reset get a random temporary password, shown once to the administrator and never stored in
 *    clear or in the audit trail; the user must replace it before anything else works (`mustChangePassword`).
 *  • A role, warehouse or active-state change reaches the user's open sessions within SESSION_REVALIDATE_MS (5 minutes).
 */

/**
 * Also the roles that may have "all business units" (group mode). Everyone else needs at least one unit, and every
 * assigned warehouse must belong to one of them. A caller that does not say (older screens, the tests) gets the units
 * of the assigned warehouses, and "all units" together with "all warehouses".
 */
export const ALL_WAREHOUSE_ROLES: readonly Role[] = ["SUPER_ADMIN", "FINANCE_AUDITOR"];
const BCRYPT_COST = 12;

const text = (max: number) => z.string().trim().min(1).max(max);
export const userSchema = z.object({
  email: z.string().trim().toLowerCase().min(3).max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email"),
  name: text(120),
  role: z.enum(ROLES),
  employeeCode: z.string().trim().max(40).optional().transform((v) => v || undefined),
  phone: z.string().trim().max(40).optional().transform((v) => v || undefined),
  locale: z.enum(["en", "tet", "pt", "id"]).default("en"),
  allWarehouses: z.boolean().default(false),
  warehouseIds: z.array(z.string().uuid()).max(100).default([]),
  /** Left out: follows `allWarehouses`. */
  allBusinessUnits: z.boolean().optional(),
  /** Left out: the units of the assigned warehouses. */
  businessUnitIds: z.array(z.string().uuid()).max(50).optional(),
  defaultWarehouseId: z.string().uuid().nullish().transform((v) => v ?? null),
});
/** Editing never touches the email (it is the account's identity). */
export const userUpdateSchema = userSchema.omit({ email: true });
export type UserInput = z.input<typeof userSchema>;
export type UserUpdateInput = z.input<typeof userUpdateSchema>;
export type ParsedUserInput = z.output<typeof userUpdateSchema>;

/** Random temporary password: 14 characters from an unambiguous alphabet, with every kind of character present. */
export function generateTemporaryPassword(): string {
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const symbols = "!#$%*+-=?@";
  const pick = (set: string) => set[randomInt(set.length)]!;
  const chars = [pick(lower), pick(upper), pick(digits), pick(symbols)];
  const all = lower + upper + digits + symbols;
  while (chars.length < 14) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

async function lockAdministration(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wms.users.admin'))`;
}

/** The business units a user gets, after the defaults (see ALL_WAREHOUSE_ROLES) are applied. */
interface UnitAssignment {
  allBusinessUnits: boolean;
  businessUnitIds: string[];
}

async function checkAssignments(tx: Prisma.TransactionClient, input: ParsedUserInput): Promise<UnitAssignment> {
  if (input.allWarehouses && !ALL_WAREHOUSE_ROLES.includes(input.role)) throw new DomainError("userAllWarehousesRole");
  const ids = [...new Set(input.warehouseIds)];
  if (!input.allWarehouses && ids.length === 0) throw new DomainError("userNeedsWarehouse");
  const warehouses = ids.length > 0 ? await tx.warehouse.findMany({ where: { id: { in: ids } }, select: { id: true, businessUnitId: true } }) : [];
  if (warehouses.length !== ids.length) throw new DomainError("userWarehouseUnknown");
  if (input.defaultWarehouseId && !input.allWarehouses && !ids.includes(input.defaultWarehouseId)) throw new DomainError("userDefaultWarehouse");
  const defaultWarehouse = input.defaultWarehouseId ? await tx.warehouse.findUnique({ where: { id: input.defaultWarehouseId }, select: { businessUnitId: true } }) : null;
  if (input.defaultWarehouseId && !defaultWarehouse) throw new DomainError("userWarehouseUnknown");

  const allBusinessUnits = input.allBusinessUnits ?? input.allWarehouses;
  if (allBusinessUnits && !ALL_WAREHOUSE_ROLES.includes(input.role)) throw new DomainError("userAllUnitsRole");
  if (allBusinessUnits) return { allBusinessUnits: true, businessUnitIds: [] };

  const unitIds = [...new Set(input.businessUnitIds ?? warehouses.map((w) => w.businessUnitId))];
  if (unitIds.length === 0) throw new DomainError("userNeedsUnit");
  if ((await tx.businessUnit.count({ where: { id: { in: unitIds } } })) !== unitIds.length) throw new DomainError("userUnitUnknown");
  // A warehouse outside the user's units could never be opened by them: refuse it rather than store a dead grant.
  if (warehouses.some((w) => !unitIds.includes(w.businessUnitId))) throw new DomainError("userWarehouseOutsideUnits");
  if (defaultWarehouse && !unitIds.includes(defaultWarehouse.businessUnitId)) throw new DomainError("userWarehouseOutsideUnits");
  return { allBusinessUnits: false, businessUnitIds: unitIds };
}

async function saveUnitAccess(tx: Prisma.TransactionClient, userId: string, units: UnitAssignment): Promise<void> {
  await tx.userBusinessUnit.deleteMany({ where: { userId, businessUnitId: { notIn: units.businessUnitIds } } });
  if (units.businessUnitIds.length > 0) {
    await tx.userBusinessUnit.createMany({ data: units.businessUnitIds.map((businessUnitId) => ({ userId, businessUnitId })), skipDuplicates: true });
  }
}

async function assertAnotherSuperAdmin(tx: Prisma.TransactionClient, excludingId: string): Promise<void> {
  const others = await tx.user.count({ where: { role: "SUPER_ADMIN", isActive: true, id: { not: excludingId } } });
  if (others === 0) throw new DomainError("userLastAdmin");
}

const snapshot = (
  u: { email: string; name: string; role: Role; isActive: boolean; allWarehouses: boolean; allBusinessUnits: boolean; employeeCode: string | null; defaultWarehouseId: string | null },
  warehouseIds: string[],
  businessUnitIds: string[],
) => ({
  email: u.email, name: u.name, role: u.role, isActive: u.isActive, allWarehouses: u.allWarehouses, employeeCode: u.employeeCode, defaultWarehouseId: u.defaultWarehouseId, warehouseIds: [...warehouseIds].sort(),
  allBusinessUnits: u.allBusinessUnits, businessUnitIds: [...businessUnitIds].sort(),
});

export async function createUser(actor: Actor, raw: UserInput): Promise<{ id: string; temporaryPassword: string }> {
  requireCan(actor, "users.manage");
  const input = userSchema.parse(raw);
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hash(temporaryPassword, BCRYPT_COST);
  const ids = [...new Set(input.warehouseIds)];

  const id = await getDb().$transaction(async (tx) => {
    await lockAdministration(tx);
    if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw new DomainError("userEmailTaken");
    if (input.employeeCode && (await tx.user.findUnique({ where: { employeeCode: input.employeeCode }, select: { id: true } }))) throw new DomainError("userCodeTaken");
    const units = await checkAssignments(tx, input);
    const created = await tx.user.create({
      data: {
        email: input.email, name: input.name, role: input.role, employeeCode: input.employeeCode ?? null, phone: input.phone ?? null, locale: input.locale,
        allWarehouses: input.allWarehouses, allBusinessUnits: units.allBusinessUnits, defaultWarehouseId: input.defaultWarehouseId, passwordHash, mustChangePassword: true, isActive: true,
        warehouseAccess: { create: ids.map((warehouseId) => ({ warehouseId })) },
        businessUnitAccess: { create: units.businessUnitIds.map((businessUnitId) => ({ businessUnitId })) },
      },
    });
    await auditAs(tx, actor, { action: "user.create", entityType: "User", entityId: created.id, after: snapshot(created, ids, units.businessUnitIds) });
    return created.id;
  });
  return { id, temporaryPassword };
}

export async function updateUser(actor: Actor, id: string, raw: UserUpdateInput): Promise<void> {
  requireCan(actor, "users.manage");
  const input = userUpdateSchema.parse(raw);
  const ids = [...new Set(input.warehouseIds)];

  await getDb().$transaction(async (tx) => {
    await lockAdministration(tx);
    const before = await tx.user.findUnique({ where: { id }, include: { warehouseAccess: { select: { warehouseId: true } }, businessUnitAccess: { select: { businessUnitId: true } } } });
    if (!before || before.email === INTEGRATION_USER_EMAIL) throw new DomainError("notFound");
    if (id === actor.id && input.role !== before.role) throw new DomainError("userSelf");
    if (before.role === "SUPER_ADMIN" && input.role !== "SUPER_ADMIN" && before.isActive) await assertAnotherSuperAdmin(tx, id);
    if (input.employeeCode && input.employeeCode !== before.employeeCode && (await tx.user.findUnique({ where: { employeeCode: input.employeeCode }, select: { id: true } }))) throw new DomainError("userCodeTaken");
    const units = await checkAssignments(tx, input);

    const updated = await tx.user.update({
      where: { id },
      data: { name: input.name, role: input.role, employeeCode: input.employeeCode ?? null, phone: input.phone ?? null, locale: input.locale, allWarehouses: input.allWarehouses, allBusinessUnits: units.allBusinessUnits, defaultWarehouseId: input.defaultWarehouseId },
    });
    await tx.userWarehouse.deleteMany({ where: { userId: id, warehouseId: { notIn: ids } } });
    if (ids.length > 0) await tx.userWarehouse.createMany({ data: ids.map((warehouseId) => ({ userId: id, warehouseId })), skipDuplicates: true });
    await saveUnitAccess(tx, id, units);
    await auditAs(tx, actor, {
      action: "user.update", entityType: "User", entityId: id,
      before: snapshot(before, before.warehouseAccess.map((a) => a.warehouseId), before.businessUnitAccess.map((a) => a.businessUnitId)),
      after: snapshot(updated, ids, units.businessUnitIds),
    });
  });
}

export async function setUserActive(actor: Actor, id: string, active: boolean): Promise<void> {
  requireCan(actor, "users.manage");
  await getDb().$transaction(async (tx) => {
    await lockAdministration(tx);
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, role: true, isActive: true, email: true } });
    if (!user || user.email === INTEGRATION_USER_EMAIL) throw new DomainError("notFound");
    if (user.isActive === active) return;
    if (!active) {
      if (id === actor.id) throw new DomainError("userSelf");
      if (user.role === "SUPER_ADMIN") await assertAnotherSuperAdmin(tx, id);
    }
    await tx.user.update({ where: { id }, data: { isActive: active } });
    await auditAs(tx, actor, { action: active ? "user.activate" : "user.deactivate", entityType: "User", entityId: id, before: { isActive: user.isActive }, after: { isActive: active, email: user.email } });
  });
}

/** New temporary password (shown once), forced change at next sign-in, any lock cleared. */
export async function resetUserPassword(actor: Actor, id: string): Promise<{ temporaryPassword: string }> {
  requireCan(actor, "users.manage");
  if (id === actor.id) throw new DomainError("userSelf");
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hash(temporaryPassword, BCRYPT_COST);
  await getDb().$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!user || user.email === INTEGRATION_USER_EMAIL) throw new DomainError("notFound");
    await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true, passwordChangedAt: null, failedLoginCount: 0, lockedUntil: null } });
    await auditAs(tx, actor, { action: "user.password_reset", entityType: "User", entityId: id, after: { email: user.email, mustChangePassword: true } });
  });
  return { temporaryPassword };
}

export async function unlockUser(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "users.manage");
  await getDb().$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!user || user.email === INTEGRATION_USER_EMAIL) throw new DomainError("notFound");
    await tx.user.update({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null } });
    await auditAs(tx, actor, { action: "user.unlock", entityType: "User", entityId: id, after: { email: user.email } });
  });
}

// ── own password ─────────────────────────────────────────────────────────────

const passwordGate = new Gate(2, 16);

/**
 * The signed-in user replaces their password. The current one is checked under the same lockout counter as sign-in (a
 * stolen session cannot be used to guess it), and the new one must pass the password rules. The caller then ends the
 * session so the user signs in again with the new password.
 */
export async function changeOwnPassword(actor: Actor, current: string, next: string): Promise<void> {
  const db = getDb();
  const user = await db.user.findUnique({ where: { id: actor.id }, select: { id: true, email: true, passwordHash: true, isActive: true } });
  if (!user || !user.isActive) throw new DomainError("forbidden");

  // The rules need no secret, so a weak new password is refused BEFORE a password attempt is counted: typing five
  // unacceptable passwords must not lock the user out of their own account.
  const early = passwordProblem(next, { email: user.email });
  if (early) throw new DomainError(`password${early[0]!.toUpperCase()}${early.slice(1)}`);

  const claim = await claimAttempt(user.id, new Date());
  if (claim.wasLocked) throw new DomainError("accountLocked");
  const matches = await passwordGate.run(() => compare(current, user.passwordHash));
  if (matches === null) {
    // Nothing was compared: give the attempt back.
    await db.user.updateMany({ where: { id: user.id, failedLoginCount: { gt: 0 } }, data: { failedLoginCount: { decrement: 1 } } });
    throw new DomainError("tryAgainLater");
  }
  if (!matches) {
    await db.$transaction((tx) => auditAs(tx, actor, { action: "user.password_change_failed", entityType: "User", entityId: user.id }));
    throw new DomainError(claim.lockedUntil ? "accountLocked" : "currentPasswordWrong");
  }

  if (next === current) {
    await db.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } }); // the current password was right
    throw new DomainError("passwordSameAsCurrent");
  }
  const passwordHash = await hash(next, BCRYPT_COST);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null } });
    await auditAs(tx, actor, { action: "user.password_change", entityType: "User", entityId: user.id });
  });
}

// ── listing ──────────────────────────────────────────────────────────────────

export const USER_LIST_CONFIG = { sortKeys: ["name", "email", "role", "lastLoginAt"], defaultSort: "name", filterKeys: ["role", "status"] } as const;

export interface UserListRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
  employeeCode: string | null;
  allWarehouses: boolean;
  warehouses: string[];
  allBusinessUnits: boolean;
  /** Codes of the assigned units. */
  businessUnits: string[];
  lastLoginAt: Date | null;
  lockedUntil: Date | null;
  mustChangePassword: boolean;
}

export async function listUsers(actor: Actor, params: ListParams): Promise<{ rows: UserListRow[]; total: number }> {
  requireCan(actor, "users.manage");
  const role = (ROLES as readonly string[]).includes(params.filters.role ?? "") ? (params.filters.role as Role) : undefined;
  const where: Prisma.UserWhereInput = {
    // The REST API's fixed identity is infrastructure, not a person: it is not listed and cannot be edited here.
    email: { not: INTEGRATION_USER_EMAIL },
    ...(role ? { role } : {}),
    ...(params.filters.status === "active" ? { isActive: true } : params.filters.status === "inactive" ? { isActive: false } : {}),
    ...(params.q ? { OR: [{ name: { contains: params.q, mode: "insensitive" } }, { email: { contains: params.q, mode: "insensitive" } }, { employeeCode: { contains: params.q, mode: "insensitive" } }] } : {}),
  };
  const sortKey = params.sort as (typeof USER_LIST_CONFIG.sortKeys)[number];
  const [total, rows] = await Promise.all([
    getDb().user.count({ where }),
    getDb().user.findMany({
      where, orderBy: [{ [sortKey]: params.dir }, { id: "asc" }], ...pageWindow(params),
      select: { id: true, email: true, name: true, role: true, isActive: true, employeeCode: true, allWarehouses: true, allBusinessUnits: true, lastLoginAt: true, lockedUntil: true, mustChangePassword: true, warehouseAccess: { select: { warehouse: { select: { code: true } } } }, businessUnitAccess: { select: { businessUnit: { select: { code: true } } } } },
    }),
  ]);
  return {
    total,
    rows: rows.map(({ warehouseAccess, businessUnitAccess, ...u }) => ({
      ...u,
      warehouses: warehouseAccess.map((a) => a.warehouse.code).sort(),
      businessUnits: businessUnitAccess.map((a) => a.businessUnit.code).sort(),
    })),
  };
}

export async function getUserForEdit(actor: Actor, id: string) {
  requireCan(actor, "users.manage");
  const user = await getDb().user.findUnique({ where: { id }, include: { warehouseAccess: { select: { warehouseId: true } }, businessUnitAccess: { select: { businessUnitId: true } } } });
  if (!user || user.email === INTEGRATION_USER_EMAIL) return null;
  const { passwordHash, warehouseAccess, businessUnitAccess, ...rest } = user;
  void passwordHash; // never leaves this function
  return { ...rest, warehouseIds: warehouseAccess.map((a) => a.warehouseId), businessUnitIds: businessUnitAccess.map((a) => a.businessUnitId) };
}

export { normaliseEmail };
