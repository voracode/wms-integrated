import { describe, expect, it } from "vitest";

import { parseIndexedLines, purchaseOrderHeaderSchema } from "../po-schema";

const A = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const B = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

describe("parseIndexedLines", () => {
  it("collects rows in index order regardless of key order", () => {
    const { lines, invalidRows } = parseIndexedLines({
      line_qty_2: "5", line_skuId_2: B, line_cost_2: "1.5",
      line_qty_0: "10", line_skuId_0: A, line_cost_0: "2",
    });
    expect(invalidRows).toEqual([]);
    expect(lines).toEqual([
      { skuId: A, qty: 10, unitCost: "2" },
      { skuId: B, qty: 5, unitCost: "1.5" },
    ]);
  });

  it("ignores a row the user never touched but flags a half-filled one", () => {
    const result = parseIndexedLines({
      line_skuId_0: "", line_qty_0: "", line_cost_0: "",
      line_skuId_1: A, line_qty_1: "", line_cost_1: "3",
      line_skuId_2: "", line_qty_2: "4", line_cost_2: "3",
    });
    expect(result.lines).toEqual([]);
    expect(result.invalidRows).toEqual([1, 2]);
  });

  it("rejects non-positive quantities, bad costs and malformed ids", () => {
    const result = parseIndexedLines({
      line_skuId_0: A, line_qty_0: "0", line_cost_0: "1",
      line_skuId_1: A, line_qty_1: "1", line_cost_1: "-2",
      line_skuId_2: "nope", line_qty_2: "1", line_cost_2: "1",
      line_skuId_3: A, line_qty_3: "1", line_cost_3: "1.23456",
    });
    expect(result.invalidRows).toEqual([0, 1, 2, 3]);
  });

  it("accepts comma decimals and ignores unrelated or oversized-index keys", () => {
    const { lines } = parseIndexedLines({ line_skuId_0: A, line_qty_0: "2,5", line_cost_0: "0,75", name: "x", line_qty_99999: "1" });
    expect(lines).toEqual([{ skuId: A, qty: 2.5, unitCost: "0.75" }]);
  });
});

describe("purchaseOrderHeaderSchema", () => {
  it("parses a valid header and turns an empty expected date into null", () => {
    const parsed = purchaseOrderHeaderSchema.parse({ supplierId: A, warehouseId: B, expectedDate: "", notes: "", release: "on" });
    expect(parsed).toMatchObject({ supplierId: A, warehouseId: B, expectedDate: null, notes: null, release: true });
  });

  it("requires a supplier and a real date", () => {
    expect(purchaseOrderHeaderSchema.safeParse({ supplierId: "", warehouseId: B, expectedDate: "", notes: "" }).success).toBe(false);
    expect(purchaseOrderHeaderSchema.safeParse({ supplierId: A, warehouseId: B, expectedDate: "2026-02-30", notes: "" }).success).toBe(false);
  });
});
