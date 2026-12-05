/**
 * Administration against a real PostgreSQL: user management (rules, forced password change, lockout, audit trail that
 * never holds a password), settings, the audit viewer's scoping/paging/redaction and the health check.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { writeAudit } from "../../audit";
import { exportAudit, searchAudit } from "../../audit-viewer";
import { parseAuditFilters } from "../../audit-format";
import { authenticate, loadSessionUser } from "../../auth/authenticate";
import { getDb } from "../../db";
import type { Actor } from "../../domain";
import { checkHealth } from "../../health";
import { changeOwnPassword, createUser, generateTemporaryPassword, listUsers, resetUserPassword, setUserActive, unlockUser, updateUser, USER_LIST_CONFIG } from "../users";
import { listSettings, updateSetting } from "../settings";
import { parseListParams } from "../../list-params";
import { passwordProblem } from "../../auth/policy";

const db = getDb();
const uid = randomUUID().slice(0, 8);

let admin: Actor;
let manager: Actor;
let operator: Actor;
let dil: { id: string };
let bcu: { id: string };

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}
const asActor = (u: { id: string; email: string; role: Actor["role"]; allWarehouses: boolean }): Actor => ({ id: u.id, email: u.email, role: u.role, allWarehouses: u.allWarehouses, warehouseIds: [] });
const newUser = (over: Record<string, unknown> = {}) => ({ email: `adm-${randomUUID().slice(0, 8)}@example.test`, name: "Admin Test", role: "OPERATOR" as const, warehouseIds: [dil.id], defaultWarehouseId: dil.id, ...over });

beforeAll(async () => {
  [admin, manager, operator] = [await actorFor("admin@wms.local"), await actorFor("manager@wms.local"), await actorFor("operator1@wms.local")];
  [dil, bcu] = [await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true } }), await db.warehouse.findUniqueOrThrow({ where: { code: "BCU" }, select: { id: true } })];
});

afterAll(async () => {
  // The audit-viewer warehouses must not stay "active": other suites pick the first active warehouse by code.
  await db.warehouse.updateMany({ where: { code: { in: [`AU1-${uid}`, `AU2-${uid}`] } }, data: { isActive: false } });
  await db.$disconnect();
});

describe("users", () => {
  it("creates an account with a one-time temporary password that must be replaced before anything else", async () => {
    const input = newUser({ locale: "pt" });
    const { id, temporaryPassword } = await createUser(admin, input);
    expect(passwordProblem(temporaryPassword)).toBeNull();
    expect(temporaryPassword).toHaveLength(14);

    const row = await db.user.findUniqueOrThrow({ where: { id }, include: { warehouseAccess: true } });
    expect(row).toMatchObject({ email: input.email, role: "OPERATOR", mustChangePassword: true, isActive: true, locale: "pt", defaultWarehouseId: dil.id });
    expect(row.warehouseAccess.map((a) => a.warehouseId)).toEqual([dil.id]);
    expect(row.passwordHash).not.toContain(temporaryPassword);

    const signedIn = await authenticate(input.email, temporaryPassword);
    expect(signedIn.status).toBe("ok");
    if (signedIn.status === "ok") expect(signedIn.user.mustChangePassword).toBe(true);

    // The trail names the user but never holds a password or a hash.
    const audit = await db.auditLog.findMany({ where: { entityId: id, action: { startsWith: "user." } } });
    expect(audit.map((a) => a.action)).toEqual(["user.create"]);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(temporaryPassword);
    expect(text).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it("enforces who may be created: only administrators, unique identities, sensible warehouse assignments", async () => {
    await expect(createUser(manager, newUser())).rejects.toMatchObject({ code: "forbidden" });
    const taken = newUser();
    await createUser(admin, taken);
    await expect(createUser(admin, { ...newUser(), email: taken.email.toUpperCase() })).rejects.toMatchObject({ code: "userEmailTaken" });
    await expect(createUser(admin, newUser({ employeeCode: "EMP-001" }))).rejects.toMatchObject({ code: "userCodeTaken" });
    await expect(createUser(admin, newUser({ warehouseIds: [] }))).rejects.toMatchObject({ code: "userNeedsWarehouse" });
    await expect(createUser(admin, newUser({ allWarehouses: true }))).rejects.toMatchObject({ code: "userAllWarehousesRole" });
    await expect(createUser(admin, newUser({ warehouseIds: [randomUUID()] }))).rejects.toMatchObject({ code: "userWarehouseUnknown" });
    await expect(createUser(admin, newUser({ defaultWarehouseId: bcu.id }))).rejects.toMatchObject({ code: "userDefaultWarehouse" });
    const auditor = await createUser(admin, newUser({ role: "FINANCE_AUDITOR", allWarehouses: true, warehouseIds: [], defaultWarehouseId: null }));
    expect(await db.user.findUniqueOrThrow({ where: { id: auditor.id } })).toMatchObject({ role: "FINANCE_AUDITOR", allWarehouses: true });
  });

  it("updates role and warehouses with before/after in the trail, and never lets an administrator change their own role", async () => {
    const { id } = await createUser(admin, newUser());
    await updateUser(admin, id, { name: "Renamed", role: "INVENTORY_CONTROLLER", warehouseIds: [dil.id, bcu.id], defaultWarehouseId: bcu.id, locale: "id" });
    const row = await db.user.findUniqueOrThrow({ where: { id }, include: { warehouseAccess: true } });
    expect(row).toMatchObject({ name: "Renamed", role: "INVENTORY_CONTROLLER", locale: "id", defaultWarehouseId: bcu.id });
    expect(row.warehouseAccess.map((a) => a.warehouseId).sort()).toEqual([dil.id, bcu.id].sort());
    await updateUser(admin, id, { name: "Renamed", role: "INVENTORY_CONTROLLER", warehouseIds: [bcu.id], defaultWarehouseId: bcu.id, locale: "id" });
    expect((await db.userWarehouse.findMany({ where: { userId: id } })).map((a) => a.warehouseId)).toEqual([bcu.id]); // removed assignments really go
    const trail = await db.auditLog.findFirstOrThrow({ where: { entityId: id, action: "user.update" }, orderBy: { occurredAt: "asc" } });
    expect(trail.before).toMatchObject({ role: "OPERATOR", warehouseIds: [dil.id] });
    expect(trail.after).toMatchObject({ role: "INVENTORY_CONTROLLER", name: "Renamed" });

    const self = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
    await expect(updateUser(admin, admin.id, { name: self.name, role: "OPERATOR", warehouseIds: [dil.id], allWarehouses: false })).rejects.toMatchObject({ code: "userSelf" });
    await expect(updateUser(admin, randomUUID(), { name: "x", role: "OPERATOR", warehouseIds: [dil.id] })).rejects.toMatchObject({ code: "notFound" });
  });

  it("never removes the last active administrator, even by two administrators acting on each other", async () => {
    const second = await createUser(admin, newUser({ role: "SUPER_ADMIN", allWarehouses: true, warehouseIds: [], defaultWarehouseId: null }));
    const secondActor = asActor({ id: second.id, email: "second@example.test", role: "SUPER_ADMIN", allWarehouses: true });
    try {
      await setUserActive(secondActor, admin.id, false); // fine: the second administrator remains
      expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).isActive).toBe(false);
      await expect(setUserActive(admin, second.id, false)).rejects.toMatchObject({ code: "userLastAdmin" });
      await expect(updateUser(admin, second.id, { name: "x", role: "OPERATOR", warehouseIds: [dil.id] })).rejects.toMatchObject({ code: "userLastAdmin" });
    } finally {
      await db.user.update({ where: { id: admin.id }, data: { isActive: true } });
      await db.user.update({ where: { id: second.id }, data: { isActive: false } });
    }
    expect(await db.user.count({ where: { role: "SUPER_ADMIN", isActive: true } })).toBeGreaterThanOrEqual(1);
    await expect(setUserActive(admin, admin.id, false)).rejects.toMatchObject({ code: "userSelf" });
  });

  it("deactivating blocks sign-in, reset replaces the password and clears a lock, unlock clears it", async () => {
    const input = newUser();
    const { id, temporaryPassword } = await createUser(admin, input);
    await setUserActive(admin, id, false);
    expect((await authenticate(input.email, temporaryPassword)).status).toBe("disabled");
    await setUserActive(admin, id, true);
    expect((await authenticate(input.email, temporaryPassword)).status).toBe("ok");

    for (let i = 0; i < 5; i++) await authenticate(input.email, "wrong-password-xyz");
    expect((await db.user.findUniqueOrThrow({ where: { id } })).lockedUntil).not.toBeNull();
    await unlockUser(admin, id);
    expect((await authenticate(input.email, temporaryPassword)).status).toBe("ok");

    for (let i = 0; i < 5; i++) await authenticate(input.email, "wrong-password-xyz");
    const stampBeforeReset = (await loadSessionUser(id))!.credential;
    const reset = await resetUserPassword(admin, id);
    expect((await loadSessionUser(id))!.credential).not.toBe(stampBeforeReset); // an administrator's reset also ends older sessions
    expect(reset.temporaryPassword).not.toBe(temporaryPassword);
    expect((await authenticate(input.email, temporaryPassword)).status).toBe("invalid");
    const again = await authenticate(input.email, reset.temporaryPassword);
    expect(again.status).toBe("ok");
    if (again.status === "ok") expect(again.user.mustChangePassword).toBe(true);
    await expect(resetUserPassword(admin, admin.id)).rejects.toMatchObject({ code: "userSelf" });
    await expect(resetUserPassword(manager, id)).rejects.toMatchObject({ code: "forbidden" });
    expect(JSON.stringify(await db.auditLog.findMany({ where: { entityId: id } }))).not.toContain(reset.temporaryPassword);
  });

  it("lets a user change their own password only with the current one, under the rules, and locks guessing", async () => {
    const input = newUser();
    const { id, temporaryPassword } = await createUser(admin, input);
    const me = asActor({ id, email: input.email, role: "OPERATOR", allWarehouses: false });

    await expect(changeOwnPassword(me, "not-my-password", "Brand-New-Secret-77")).rejects.toMatchObject({ code: "currentPasswordWrong" });
    await expect(changeOwnPassword(me, temporaryPassword, "short")).rejects.toMatchObject({ code: "passwordTooShort" });
    await expect(changeOwnPassword(me, temporaryPassword, temporaryPassword)).rejects.toMatchObject({ code: "passwordSameAsCurrent" });
    await expect(changeOwnPassword(me, temporaryPassword, "alllowercaseletters")).rejects.toMatchObject({ code: "passwordTooSimple" });

    // Unacceptable new passwords never count as password guesses: six of them do not lock the account.
    for (let i = 0; i < 6; i++) await expect(changeOwnPassword(me, temporaryPassword, "weakweakweak")).rejects.toMatchObject({ code: "passwordTooSimple" });
    expect((await db.user.findUniqueOrThrow({ where: { id } })).lockedUntil).toBeNull();

    const stampBefore = (await loadSessionUser(id))!.credential;
    await changeOwnPassword(me, temporaryPassword, "Brand-New-Secret-77");
    // The password changed, so the stamp carried by every older session token no longer matches: those sessions end.
    const stampAfter = (await loadSessionUser(id))!.credential;
    expect(stampAfter).not.toBe(stampBefore);
    expect((await loadSessionUser(id))!.credential).toBe(stampAfter); // stable while the password stays
    const row = await db.user.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ mustChangePassword: false, failedLoginCount: 0 });
    expect(row.passwordChangedAt).not.toBeNull();
    expect((await authenticate(input.email, temporaryPassword)).status).toBe("invalid");
    const fresh = await authenticate(input.email, "Brand-New-Secret-77");
    expect(fresh.status).toBe("ok");
    if (fresh.status === "ok") expect(fresh.user.mustChangePassword).toBe(false);

    // Guessing the current password through this form hits the same lockout as the sign-in page.
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) await changeOwnPassword(me, "guess-number-" + i, "Another-Secret-88").catch((e) => codes.push(e.code));
    expect(codes.slice(0, 4)).toEqual(Array(4).fill("currentPasswordWrong"));
    expect(codes.slice(4)).toEqual(["accountLocked", "accountLocked"]);
    expect(JSON.stringify(await db.auditLog.findMany({ where: { entityId: id } }))).not.toMatch(/Brand-New-Secret|Another-Secret/);
  });

  it("lists users with search and filters, without exposing password hashes", async () => {
    const marker = `Zq${uid}`;
    await createUser(admin, newUser({ name: `${marker} One` }));
    await createUser(admin, newUser({ name: `${marker} Two`, role: "INVENTORY_CONTROLLER" }));
    const params = (raw: Record<string, string>) => parseListParams(raw, USER_LIST_CONFIG);
    const all = await listUsers(admin, params({ q: marker }));
    expect(all.total).toBe(2);
    expect(all.rows[0]).toMatchObject({ warehouses: ["DIL"], mustChangePassword: true });
    expect(JSON.stringify(all.rows)).not.toMatch(/passwordHash|\$2[aby]\$/);
    expect((await listUsers(admin, params({ q: marker, role: "INVENTORY_CONTROLLER" }))).total).toBe(1);
    expect((await listUsers(admin, params({ q: marker, status: "inactive" }))).total).toBe(0);
    await expect(listUsers(manager, params({}))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps the REST API's fixed identity out of reach: not listed, not editable, not resettable", async () => {
    const email = "integration@wms.local";
    const system = (await db.user.findUnique({ where: { email } })) ?? (await db.user.create({ data: { email, name: "Integration", passwordHash: "x", role: "WAREHOUSE_MANAGER", allWarehouses: true, isActive: false } }));
    expect((await listUsers(admin, parseListParams({ q: "integration" }, USER_LIST_CONFIG))).rows.some((r) => r.email === email)).toBe(false);
    await expect(updateUser(admin, system.id, { name: "x", role: "OPERATOR", warehouseIds: [dil.id] })).rejects.toMatchObject({ code: "notFound" });
    await expect(setUserActive(admin, system.id, true)).rejects.toMatchObject({ code: "notFound" });
    await expect(resetUserPassword(admin, system.id)).rejects.toMatchObject({ code: "notFound" });
    await expect(unlockUser(admin, system.id)).rejects.toMatchObject({ code: "notFound" });
    expect((await db.user.findUniqueOrThrow({ where: { id: system.id } })).isActive).toBe(false);
  });

  it("generates temporary passwords that satisfy the policy every time", () => {
    for (let i = 0; i < 200; i++) expect(passwordProblem(generateTemporaryPassword()), "generated").toBeNull();
    expect(new Set(Array.from({ length: 50 }, generateTemporaryPassword)).size).toBe(50);
  });
});

describe("settings", () => {
  it("validates, stores and audits a change, and refuses anything else", async () => {
    const key = "outbound.sla.at_risk_minutes";
    const before = await db.systemSetting.findUnique({ where: { key } });
    try {
      await updateSetting(admin, key, "150");
      expect((await db.systemSetting.findUniqueOrThrow({ where: { key } })).value).toBe(150);
      const trail = await db.auditLog.findFirstOrThrow({ where: { action: "setting.update", entityId: key }, orderBy: { occurredAt: "desc" } });
      expect(trail.after).toBe(150);
      expect(trail).toMatchObject({ userId: admin.id, entityType: "SystemSetting" });

      await expect(updateSetting(admin, key, "1")).rejects.toMatchObject({ code: "settingOutOfRange", params: { key } });
      await expect(updateSetting(admin, key, "abc")).rejects.toMatchObject({ code: "settingNotANumber" });
      await expect(updateSetting(admin, "finance.gl.nonexistent", "1")).rejects.toMatchObject({ code: "notFound" });
      await expect(updateSetting(manager, key, "100")).rejects.toMatchObject({ code: "forbidden" });
      expect((await db.systemSetting.findUniqueOrThrow({ where: { key } })).value).toBe(150); // unchanged by the refusals

      const listed = (await listSettings(admin)).find((s) => s.definition.key === key)!;
      expect(listed).toMatchObject({ value: 150, input: "150", stored: true, updatedBy: "admin@wms.local" });
      await expect(listSettings(operator)).rejects.toMatchObject({ code: "forbidden" });
    } finally {
      if (before) await db.systemSetting.update({ where: { key }, data: { value: before.value as number } });
    }
  });
});

describe("audit viewer", () => {
  const tag = `zz${uid.slice(0, 6)}`;
  let w1: { id: string };
  let w2: { id: string };
  let scoped: Actor;
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

  beforeAll(async () => {
    [w1, w2] = [await db.warehouse.create({ data: { code: `AU1-${uid}`, name: "Audit 1" }, select: { id: true } }), await db.warehouse.create({ data: { code: `AU2-${uid}`, name: "Audit 2" }, select: { id: true } })];
    scoped = { ...manager, allWarehouses: false, warehouseIds: [w1.id] };
    const row = (action: string, minutesAgo: number, warehouseId: string | null, extra: Record<string, unknown> = {}) =>
      db.auditLog.create({ data: { action: `${tag}.${action}`, entityType: "AuditTest", entityId: `E-${tag}`, userEmail: `actor-${tag}@example.test`, occurredAt: at(minutesAgo), warehouseId, ...extra } });
    for (let i = 0; i < 5; i++) await row("create", 10 + i, w1.id);
    await row("update", 20, w2.id, { before: { passwordHash: "$2b$12$abc", note: "kept" }, after: { apiKey: "wms_x", note: "kept" } });
    await row("login", 30, null, { source: "API" });
    await writeAudit({ action: `${tag}.written`, entityType: "AuditTest", warehouseId: w1.id, userEmail: `actor-${tag}@example.test` });
  });

  const filters = (extra: Record<string, string> = {}) => parseAuditFilters({ action: `${tag}.`, ...extra });

  it("shows administrators everything and a manager only the rows of their own warehouses", async () => {
    const all = await searchAudit(admin, filters(), undefined, 100);
    expect(all.rows).toHaveLength(8);
    const mine = await searchAudit(scoped, filters(), undefined, 100);
    expect(mine.rows.map((r) => r.action).sort()).toEqual([...Array(5).fill(`${tag}.create`), `${tag}.written`].sort());
    expect(mine.rows.every((r) => r.warehouseCode?.startsWith("AU1"))).toBe(true); // no foreign warehouse, no warehouse-less rows
    // Asking for another warehouse's rows does not widen the scope.
    expect((await searchAudit(scoped, filters({ warehouse: w2.id }), undefined, 100)).rows).toHaveLength(0);
    expect((await searchAudit(admin, filters({ warehouse: w2.id }), undefined, 100)).rows).toHaveLength(1);
    await expect(searchAudit(operator, filters())).rejects.toMatchObject({ code: "forbidden" });
    await expect(exportAudit(operator, filters())).rejects.toMatchObject({ code: "forbidden" });
  });

  it("filters by action prefix (any case), user, source and entity", async () => {
    expect((await searchAudit(admin, parseAuditFilters({ action: `${tag.toUpperCase()}.CRE` }), undefined, 100)).rows).toHaveLength(5);
    expect((await searchAudit(admin, filters({ source: "API" }), undefined, 100)).rows.map((r) => r.action)).toEqual([`${tag}.login`]);
    expect((await searchAudit(admin, filters({ user: `ACTOR-${tag}` }), undefined, 100)).rows).toHaveLength(8);
    expect((await searchAudit(admin, filters({ entityType: "AuditTest", entityId: `E-${tag}` }), undefined, 100)).rows).toHaveLength(7);
    expect((await searchAudit(admin, filters({ user: "nobody-at-all" }), undefined, 100)).rows).toHaveLength(0);
  });

  it("pages newest first without gaps or repeats, and refuses a forged cursor", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await searchAudit(admin, filters(), cursor, 3);
      expect(page.rows.length).toBeLessThanOrEqual(3);
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(8);
    const times = (await searchAudit(admin, filters(), undefined, 100)).rows.map((r) => r.occurredAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    await expect(searchAudit(admin, filters(), "forged-cursor")).rejects.toMatchObject({ code: "cursorInvalid" });
  });

  it("never shows credentials stored in an older row and exports within the caller's scope", async () => {
    const rows = (await searchAudit(admin, filters({ action: `${tag}.update` }), undefined, 10)).rows;
    expect(rows[0]!.before).toEqual({ passwordHash: "[redacted]", note: "kept" });
    expect(rows[0]!.after).toEqual({ apiKey: "[redacted]", note: "kept" });
    const exported = await exportAudit(scoped, filters());
    expect(exported.truncated).toBe(false);
    expect(exported.rows).toHaveLength(6);
    expect(JSON.stringify(exported.rows)).not.toContain("$2b$12$abc");
  });
});

describe("health", () => {
  it("reports the three dependencies without leaking anything else", async () => {
    const report = await checkHealth();
    expect(report.checks.database).toBe(true);
    expect(["ok", "degraded"]).toContain(report.status);
    expect(Object.keys(report).sort()).toEqual(["at", "checks", "status", "uptimeSeconds"]);
    expect(Object.keys(report.checks).sort()).toEqual(["database", "redis", "worker"]);
  });
});
