import type { NextRequest } from "next/server";

import { snapshot } from "@/lib/actions/context";
import { currentActor } from "@/lib/actions/actor";
import { AUDIT_EXPORT_LIMIT, csvLine, parseAuditFilters, type AuditFilters } from "@/lib/audit-format";
import { exportAudit } from "@/lib/audit-viewer";
import { formatDiliStamp } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { auditAs, DomainError } from "@/lib/domain";
import { ForbiddenError, UnauthenticatedError } from "@/lib/rbac/guards";

/** The export reads the live audit trail: it must never be cached or prefetched. */
export const dynamic = "force-dynamic";

/** Memory budget of one export (characters of CSV text). */
const MAX_EXPORT_CHARS = 25_000_000;

const HEADER = [
  "time_dili", "time_utc", "user_email", "user_role", "source", "action", "entity_type", "entity_id", "warehouse",
  "request_id", "ip_address", "api_key_id", "before", "after", "metadata",
] as const;

/** Only the filters that were set, so the audit row of an export says exactly what was exported. */
function filterSummary(filters: AuditFilters): Record<string, string> {
  const entries: [string, string | undefined][] = [
    ["from", filters.period.fromKey], ["to", filters.period.toKey], ["action", filters.action], ["entityType", filters.entityType],
    ["entityId", filters.entityId], ["user", filters.user], ["source", filters.source], ["warehouseId", filters.warehouseId],
  ];
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * GET /admin/audit/export?<the same filters as the screen> → the matching entries as CSV (at most AUDIT_EXPORT_LIMIT).
 * Reading the trail in bulk is itself an auditable act, so one `audit.export` row is written BEFORE any data leaves:
 * if that row cannot be written, nothing is returned.
 */
export async function GET(request: NextRequest): Promise<Response> {
  let actor;
  try {
    // Checks the session and `audit.view`, and captures who and from where for the audit row.
    actor = await currentActor("audit.view");
  } catch (error) {
    if (error instanceof UnauthenticatedError) return plain(401, "Unauthorized");
    if (error instanceof ForbiddenError) return plain(403, "Forbidden");
    throw error;
  }

  const filters = parseAuditFilters(Object.fromEntries(request.nextUrl.searchParams));

  let result;
  try {
    result = await exportAudit(actor, filters);
  } catch (error) {
    if (error instanceof DomainError && error.code === "forbidden") return plain(403, "Forbidden");
    throw error;
  }
  // Rows are turned into lines until the size budget is spent: a few huge before/after documents must not be able to
  // exhaust the server's memory. The newest rows come first, so what is cut is the oldest.
  const lines = [csvLine(HEADER)];
  let bytes = lines[0]!.length;
  let exported = 0;
  let truncated = result.truncated;
  for (const row of result.rows) {
    const line = csvLine([
      formatDiliStamp(row.occurredAt), row.occurredAt.toISOString(), row.userEmail, row.userRole, row.source, row.action, row.entityType,
      row.entityId, row.warehouseCode, row.requestId, row.ipAddress, row.apiKeyId, row.before, row.after, row.metadata,
    ]);
    if (bytes + line.length > MAX_EXPORT_CHARS) {
      truncated = true;
      break;
    }
    lines.push(line);
    bytes += line.length + 2;
    exported++;
  }
  // The file itself says it is incomplete: a partial audit export taken for a complete one is worse than none.
  if (truncated) lines.push(csvLine([`# INCOMPLETE: only the newest ${exported} entries are included (limit ${AUDIT_EXPORT_LIMIT} entries or ${MAX_EXPORT_CHARS / 1_000_000} MB). Narrow the filter to export the rest.`]));

  await getDb().$transaction((tx) =>
    auditAs(tx, actor, {
      action: "audit.export",
      entityType: "AuditLog",
      after: snapshot({ filters: filterSummary(filters), rows: exported, truncated }),
    }),
  );

  const headers: Record<string, string> = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="audit-${filters.period.fromKey}_${filters.period.toKey}.csv"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (truncated) headers["X-Export-Truncated"] = "true";

  // The byte-order mark lets Excel read the UTF-8 text (names, Tetum and Portuguese accents) correctly.
  return new Response(`﻿${lines.join("\r\n")}\r\n`, { headers });
}
