import type { Prisma } from "@/generated/prisma/client";

import { getDb, type Tx } from "./db";
import type { RoleName } from "./rbac/permissions";

export type AuditSourceName = "UI" | "API" | "INTEGRATION" | "SYSTEM";

export interface AuditEntry {
  /** Dotted verb, e.g. "auth.login.success", "sku.update". */
  action: string;
  entityType: string;
  entityId?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  userRole?: RoleName | null;
  apiKeyId?: string | null;
  source?: AuditSourceName;
  warehouseId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonValue;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

const clip = (value: string | null | undefined, max: number): string | null =>
  value ? value.slice(0, max) : null;

/**
 * Append an audit record. Business code must call this INSIDE its own
 * transaction (pass `tx`) so the change and its audit trail commit or roll back
 * together; the table is append-only at the database level.
 */
export async function writeAudit(entry: AuditEntry, tx?: Tx): Promise<void> {
  const client = tx ?? getDb();
  await client.auditLog.create({
    data: {
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      userId: entry.userId ?? null,
      userEmail: clip(entry.userEmail, 320),
      userRole: entry.userRole ?? null,
      apiKeyId: entry.apiKeyId ?? null,
      source: entry.source ?? "UI",
      warehouseId: entry.warehouseId ?? null,
      before: entry.before,
      after: entry.after,
      metadata: entry.metadata,
      ipAddress: clip(entry.ipAddress, 64),
      userAgent: clip(entry.userAgent, 400),
      requestId: entry.requestId ?? null,
    },
  });
}

/**
 * Best-effort variant for security telemetry (sign-in attempts) where a logging
 * failure must not turn into an outage. Never use it for business changes.
 */
export async function writeAuditSafely(entry: AuditEntry): Promise<void> {
  try {
    await writeAudit(entry);
  } catch (error) {
    console.error("[audit] failed to record", entry.action, error);
  }
}
