import { writeAudit, type AuditEntry } from "./audit";
import type { Tx } from "./db";
import { can, type Permission, type RoleName } from "./rbac/permissions";

/**
 * A business-rule failure the user can understand and fix (wrong state, over-
 * receipt, unknown barcode…). `code` is a translation key under `errors.*`;
 * `params` fill its ICU placeholders. Anything else thrown is a bug or an outage.
 */
export class DomainError extends Error {
  constructor(
    public readonly code: string,
    public readonly params: Record<string, string | number> = {},
  ) {
    super(code);
    this.name = "DomainError";
  }
}

/**
 * Who is acting. Domain services receive this instead of reading a session, so
 * they run identically from a server action, a background job or a test — and
 * enforce permission and warehouse access themselves.
 */
export interface Actor {
  id: string;
  email: string | null;
  role: RoleName;
  allWarehouses: boolean;
  warehouseIds: readonly string[];
  /**
   * Business units the actor may act for. Left out by system and API actors, which then follow `allWarehouses`
   * (an actor allowed every warehouse is allowed every unit).
   */
  allBusinessUnits?: boolean;
  businessUnitIds?: readonly string[];
  ipAddress?: string | null;
  userAgent?: string | null;
  /** Where the action came from; defaults to the web UI. REST callers set "API" so the audit trail says so. */
  source?: "UI" | "API" | "INTEGRATION" | "SYSTEM";
  /** The API key behind an `API` action. */
  apiKeyId?: string | null;
  requestId?: string | null;
}

export function requireCan(actor: Actor, permission: Permission): void {
  if (!can(actor.role, permission)) throw new DomainError("forbidden");
}

export function requireWarehouse(actor: Actor, warehouseId: string): void {
  if (!actor.allWarehouses && !actor.warehouseIds.includes(warehouseId)) throw new DomainError("forbidden");
}

/** May the actor act for this business unit? */
export function canUseBusinessUnit(actor: Pick<Actor, "allWarehouses" | "allBusinessUnits" | "businessUnitIds">, businessUnitId: string): boolean {
  if (actor.allBusinessUnits ?? actor.allWarehouses) return true;
  return (actor.businessUnitIds ?? []).includes(businessUnitId);
}

export function requireBusinessUnit(actor: Actor, businessUnitId: string): void {
  if (!canUseBusinessUnit(actor, businessUnitId)) throw new DomainError("forbidden");
}

/** Audit row for a domain action, written inside the caller's transaction. */
export async function auditAs(
  tx: Tx,
  actor: Actor,
  entry: Pick<AuditEntry, "action" | "entityType" | "entityId" | "warehouseId" | "before" | "after" | "metadata">,
): Promise<void> {
  await writeAudit(
    {
      ...entry,
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      source: actor.source ?? "UI",
      apiKeyId: actor.apiKeyId ?? null,
      requestId: actor.requestId ?? null,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    },
    tx,
  );
}
