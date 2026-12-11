import { z } from "zod";

import { checkbox, decimal, num, optionalDateOnly, optionalText, uuid } from "../validation";

import { MAX_PO_LINES } from "./po-limits";

export const purchaseOrderHeaderSchema = z.object({
  supplierId: uuid,
  warehouseId: uuid,
  expectedDate: optionalDateOnly,
  notes: optionalText(1000),
  release: checkbox,
});

const lineSchema = z.object({
  skuId: uuid,
  qty: num({ min: 0, exclusiveMin: true, max: 10_000_000 }).refine((n) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6, "invalidNumber"),
  unitCost: decimal(4, { max: 10_000_000 }),
});

export interface ParsedLines {
  lines: z.output<typeof lineSchema>[];
  /** Index (as typed on the form) of every row that failed validation. */
  invalidRows: number[];
}

/**
 * The PO form posts a variable number of rows as line_skuId_0 / line_qty_0 /
 * line_cost_0, line_skuId_1 …. Rows left completely empty are ignored (an
 * unused "add a line" row); half-filled rows are reported as invalid.
 */
export function parseIndexedLines(values: Record<string, string>): ParsedLines {
  const rows = new Map<number, { skuId: string; qty: string; unitCost: string }>();
  let overflow = false;
  for (const [key, value] of Object.entries(values)) {
    const match = /^line_(skuId|qty|cost)_(\d{1,4})$/.exec(key);
    if (!match) continue;
    const index = Number(match[2]);
    if (index >= MAX_PO_LINES) {
      overflow = true; // reported below as an invalid row, never silently dropped
      continue;
    }
    const row = rows.get(index) ?? { skuId: "", qty: "", unitCost: "" };
    if (match[1] === "skuId") row.skuId = value;
    else if (match[1] === "qty") row.qty = value;
    else row.unitCost = value;
    rows.set(index, row);
  }

  const lines: ParsedLines["lines"] = [];
  const invalidRows: number[] = [];
  for (const index of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(index)!;
    if (!row.skuId.trim() && !row.qty.trim()) continue; // untouched row
    const parsed = lineSchema.safeParse(row);
    if (parsed.success) lines.push(parsed.data);
    else invalidRows.push(index);
  }
  if (overflow) invalidRows.push(MAX_PO_LINES);
  return { lines, invalidRows };
}
