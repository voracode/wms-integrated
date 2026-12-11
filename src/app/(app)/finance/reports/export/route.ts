import type { NextRequest } from "next/server";

import { currentActor } from "@/lib/actions/actor";
import { snapshot } from "@/lib/actions/context";
import { isDateKey, toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { auditAs, DomainError } from "@/lib/domain";
import { ForbiddenError, UnauthenticatedError } from "@/lib/rbac/guards";
import { buildReport, PERIOD_REPORTS, REPORT_PERMISSION, REPORT_TYPES, type ReportType } from "@/lib/reports/unit-exports";
import { getUnitScope } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { buildXlsx, XLSX_CONTENT_TYPE } from "@/lib/xlsx";

/** Exports read live books: never cached or prefetched. */
export const dynamic = "force-dynamic";

/**
 * Exports building at once in this server process. A big workbook takes tens of MB while it is built; two at a time
 * keeps a burst of downloads from exhausting the memory.
 */
const MAX_CONCURRENT_EXPORTS = 2;
let running = 0;

/** Longest period one export may span. */
const MAX_PERIOD_DAYS = 366;

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}


/**
 * GET /finance/reports/export?type=<report>&from=YYYY-MM-DD&to=YYYY-MM-DD → one Excel workbook, limited to the units and
 * warehouses selected in the switcher (and visible to the reader). Like the audit export, the export is audited before
 * any data leaves.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;
  const type = params.get("type") ?? "";
  if (!(REPORT_TYPES as readonly string[]).includes(type)) return plain(400, "Unknown report");
  const report = type as ReportType;

  let actor;
  try {
    actor = await currentActor(REPORT_PERMISSION[report]);
  } catch (error) {
    if (error instanceof UnauthenticatedError) return plain(401, "Unauthorized");
    if (error instanceof ForbiddenError) return plain(403, "Forbidden");
    throw error;
  }

  const today = toDiliDateKey(new Date());
  const fromParam = params.get("from");
  const toParam = params.get("to");
  const fromKey = isDateKey(fromParam) ? fromParam : `${today.slice(0, 7)}-01`;
  const toKey = isDateKey(toParam) ? toParam : today;
  if (PERIOD_REPORTS.includes(report)) {
    const days = (Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86_400_000;
    if (days < 0 || days > MAX_PERIOD_DAYS) return plain(400, "Invalid period");
  }

  const [units, warehouses] = await Promise.all([getUnitScope(), getWarehouseScope()]);
  // Warehouses of the selected units only, so a unit filter and a warehouse filter can never disagree.
  const unitIds = units.ids;
  const warehouseIds = warehouses.available.filter((w) => warehouses.ids.includes(w.id) && unitIds.includes(w.businessUnitId)).map((w) => w.id);
  if (unitIds.length === 0) return plain(403, "Forbidden");

  if (running >= MAX_CONCURRENT_EXPORTS) {
    return new Response("Other exports are being built: try again in a moment.", {
      status: 429, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "10" },
    });
  }
  running++;
  try {
    return await exportWorkbook(actor, report, { unitIds, warehouseIds, fromKey, toKey, today, unitLabel: units.current?.code ?? "group" });
  } finally {
    running--;
  }
}

async function exportWorkbook(
  actor: Awaited<ReturnType<typeof currentActor>>,
  report: ReportType,
  scope: { unitIds: string[]; warehouseIds: string[]; fromKey: string; toKey: string; today: string; unitLabel: string },
): Promise<Response> {
  const { unitIds, warehouseIds, fromKey, toKey, today, unitLabel } = scope;
  let sheets;
  try {
    sheets = await buildReport(report, { unitIds, warehouseIds, fromKey, toKey });
  } catch (error) {
    if (error instanceof DomainError && error.code === "exportTooLarge") return plain(413, "Too many rows: choose a shorter period or fewer warehouses.");
    throw error;
  }
  const rows = sheets.reduce((n, s) => n + s.rows.length, 0);

  await getDb().$transaction((tx) =>
    auditAs(tx, actor, {
      action: "report.export",
      entityType: "Report",
      after: snapshot({ report, ...(PERIOD_REPORTS.includes(report) ? { from: fromKey, to: toKey } : {}), units: unitIds.length, warehouses: warehouseIds.length, rows }),
    }),
  );

  const suffix = PERIOD_REPORTS.includes(report) ? `${fromKey}_${toKey}` : today;
  const file = buildXlsx(sheets);
  // A view of the workbook's own bytes, not a copy: a big export is held in memory once.
  return new Response(new Uint8Array(file.buffer as ArrayBuffer, file.byteOffset, file.length), {
    headers: {
      "Content-Type": XLSX_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${report}-${unitLabel}-${suffix}.xlsx"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
