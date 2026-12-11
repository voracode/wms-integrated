import "server-only";

import { Prisma, type Role } from "@/generated/prisma/client";

import { AUDIT_EXPORT_LIMIT, AUDIT_PAGE_SIZE, decodeAuditCursor, encodeAuditCursor, redact, type AuditFilters } from "./audit-format";
import { getDb } from "./db";
import { DomainError, requireCan, type Actor } from "./domain";

/**
 * Read side of the audit trail. The trail itself is append-only (database triggers); this module only ever reads it,
 * and only what the caller may see: administrators and the finance auditor see every warehouse, anyone else only the
 * rows of their own warehouses (rows with no warehouse — sign-ins, user and setting changes — are theirs to miss).
 */

export interface AuditRow {
  id: string;
  occurredAt: Date;
  userEmail: string | null;
  userRole: Role | null;
  source: string;
  apiKeyId: string | null;
  warehouseCode: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  ipAddress: string | null;
  requestId: string | null;
}

function whereFor(actor: Pick<Actor, "allWarehouses" | "warehouseIds">, filters: AuditFilters): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [{ occurredAt: { gte: filters.period.from, lt: filters.period.to } }];
  if (!actor.allWarehouses) and.push({ warehouseId: { in: [...actor.warehouseIds] } });
  if (filters.warehouseId) {
    // A warehouse outside the caller's scope is the same as no rows at all.
    and.push({ warehouseId: filters.warehouseId });
  }
  if (filters.action) and.push({ action: { startsWith: filters.action, mode: "insensitive" } });
  if (filters.entityType) and.push({ entityType: filters.entityType });
  if (filters.entityId) and.push({ entityId: filters.entityId });
  if (filters.user) and.push({ userEmail: { contains: filters.user, mode: "insensitive" } });
  if (filters.source) and.push({ source: filters.source });
  return { AND: and };
}

const SELECT = {
  id: true, occurredAt: true, userEmail: true, userRole: true, source: true, apiKeyId: true, warehouseId: true, action: true, entityType: true,
  entityId: true, before: true, after: true, metadata: true, ipAddress: true, requestId: true,
} satisfies Prisma.AuditLogSelect;

type Fetched = Prisma.AuditLogGetPayload<{ select: typeof SELECT }>;

async function present(rows: Fetched[]): Promise<AuditRow[]> {
  const ids = [...new Set(rows.flatMap((r) => (r.warehouseId ? [r.warehouseId] : [])))];
  const warehouses = ids.length ? await getDb().warehouse.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }) : [];
  const code = new Map(warehouses.map((w) => [w.id, w.code]));
  return rows.map((r) => ({
    id: r.id, occurredAt: r.occurredAt, userEmail: r.userEmail, userRole: r.userRole, source: r.source, apiKeyId: r.apiKeyId,
    warehouseCode: r.warehouseId ? (code.get(r.warehouseId) ?? null) : null,
    action: r.action, entityType: r.entityType, entityId: r.entityId,
    before: redact(r.before), after: redact(r.after), metadata: redact(r.metadata), ipAddress: r.ipAddress, requestId: r.requestId,
  }));
}

/** One page of the trail, newest first, with the cursor of the next page (null at the end). */
export async function searchAudit(actor: Actor, filters: AuditFilters, cursor?: string, limit = AUDIT_PAGE_SIZE): Promise<{ rows: AuditRow[]; nextCursor: string | null }> {
  requireCan(actor, "audit.view");
  const after = decodeAuditCursor(cursor);
  if (cursor && !after) throw new DomainError("cursorInvalid");
  const where = whereFor(actor, filters);
  const page = Math.min(Math.max(1, limit), 200);
  const rows = await getDb().auditLog.findMany({
    where: after
      ? { AND: [where, { OR: [{ occurredAt: { lt: after.occurredAt } }, { occurredAt: after.occurredAt, id: { lt: after.id } }] }] }
      : where,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: page + 1,
    select: SELECT,
  });
  const shown = rows.slice(0, page);
  const last = shown.at(-1);
  return { rows: await present(shown), nextCursor: rows.length > page && last ? encodeAuditCursor(last.occurredAt, last.id) : null };
}

/** Every row of the filter (capped), newest first, for the CSV export. */
export async function exportAudit(actor: Actor, filters: AuditFilters): Promise<{ rows: AuditRow[]; truncated: boolean }> {
  requireCan(actor, "audit.view");
  const rows = await getDb().auditLog.findMany({ where: whereFor(actor, filters), orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: AUDIT_EXPORT_LIMIT + 1, select: SELECT });
  return { rows: await present(rows.slice(0, AUDIT_EXPORT_LIMIT)), truncated: rows.length > AUDIT_EXPORT_LIMIT };
}

/** Distinct entity types and action prefixes seen recently, for the filter drop-downs (kept small on purpose). */
export async function auditFacets(actor: Actor): Promise<{ entityTypes: string[]; actionGroups: string[] }> {
  requireCan(actor, "audit.view");
  const db = getDb();
  const scope = actor.allWarehouses ? Prisma.empty : Prisma.sql`AND "warehouseId" = ANY(${[...actor.warehouseIds]}::uuid[])`;
  // Bounded to the last 90 days so the query stays on the occurredAt index however large the trail grows.
  const [types, groups] = await Promise.all([
    db.$queryRaw<{ value: string }[]>`SELECT DISTINCT "entityType" AS value FROM audit_logs WHERE "occurredAt" >= (now() AT TIME ZONE 'UTC') - interval '90 days' ${scope} ORDER BY 1 LIMIT 200`,
    db.$queryRaw<{ value: string }[]>`SELECT DISTINCT split_part(action, '.', 1) AS value FROM audit_logs WHERE "occurredAt" >= (now() AT TIME ZONE 'UTC') - interval '90 days' ${scope} ORDER BY 1 LIMIT 200`,
  ]);
  return { entityTypes: types.map((t) => t.value), actionGroups: groups.map((g) => g.value) };
}
