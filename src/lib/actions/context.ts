import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { headers } from "next/headers";

import { writeAudit, type AuditEntry } from "@/lib/audit";
import { clientIpFrom } from "@/lib/client-ip";
import type { Tx } from "@/lib/db";
import type { AppSession } from "@/lib/rbac/guards";

/** Who did it, from where — attached to every audit record written by a server action. */
export async function auditContext(session: AppSession) {
  const h = await headers();
  return {
    userId: session.user.id,
    userEmail: session.user.email ?? null,
    userRole: session.user.role,
    source: "UI" as const,
    ipAddress: clientIpFrom(h),
    userAgent: h.get("user-agent"),
  };
}

/** Write an audit row inside the caller's transaction. */
export async function audit(
  tx: Tx,
  session: AppSession,
  entry: Pick<AuditEntry, "action" | "entityType" | "entityId" | "warehouseId" | "before" | "after" | "metadata">,
): Promise<void> {
  await writeAudit({ ...(await auditContext(session)), ...entry }, tx);
}

/** JSON-safe copy (Decimal → string, Date → ISO) for audit before/after snapshots. */
export const snapshot = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

/** Only the listed keys, for compact audit diffs. */
export function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<T, K>;
}

/** Selected row ids from a bulk form, ignoring anything that is not a UUID. */
export function selectedIds(formData: FormData): string[] {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return [...new Set(formData.getAll("ids").filter((v): v is string => typeof v === "string" && uuid.test(v)))].slice(0, 500);
}
