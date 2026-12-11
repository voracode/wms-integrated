import { Prisma } from "@/generated/prisma/client";

import { diliDayRange, formatDiliStamp } from "../datetime";
import { getDb } from "../db";
import { DomainError } from "../domain";
import { interUnitBalances } from "../finance/intercompany";
import type { Permission } from "../rbac/permissions";
import type { Sheet } from "../xlsx";

/**
 * The reports a unit's people take to Excel: stock on hand, stock movements, inventory value, journal entries and
 * inter-unit balances. Each is limited to the warehouses (or units) the reader may see; a period applies to movements
 * and journals. Sheet headers stay in English, the language of the accounts and the API.
 */

export const REPORT_TYPES = ["stock", "movements", "valuation", "journals", "interUnit"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_PERMISSION: Record<ReportType, Permission> = {
  stock: "inventory.ledger.view",
  movements: "inventory.ledger.view",
  valuation: "valuation.view",
  journals: "valuation.view",
  interUnit: "valuation.view",
};

/** Reports over a period (the others are as of now). */
export const PERIOD_REPORTS: readonly ReportType[] = ["movements", "journals"];

/** Most rows in one sheet: past this, the reader is asked for a shorter period. */
export const MAX_EXPORT_ROWS = 100_000;

export interface ReportScope {
  unitIds: string[];
  warehouseIds: string[];
  /** Date keys YYYY-MM-DD (Dili), inclusive. */
  fromKey: string;
  toKey: string;
}

const num = (value: Prisma.Decimal | null | undefined): number | null => (value === null || value === undefined ? null : value.toNumber());

function guard(count: number): void {
  if (count > MAX_EXPORT_ROWS) throw new DomainError("exportTooLarge", { n: MAX_EXPORT_ROWS });
}

async function unitCodes(): Promise<Map<string, string>> {
  const units = await getDb().businessUnit.findMany({ select: { id: true, code: true } });
  return new Map(units.map((u) => [u.id, u.code]));
}

export async function buildReport(type: ReportType, scope: ReportScope): Promise<Sheet[]> {
  switch (type) {
    case "stock":
      return [await stockSheet(scope)];
    case "movements":
      return [await movementSheet(scope)];
    case "valuation":
      return [await valuationSheet(scope)];
    case "journals":
      return [await journalSheet(scope)];
    case "interUnit":
      return [await interUnitSheet(scope)];
  }
}

async function stockSheet(scope: ReportScope): Promise<Sheet> {
  const db = getDb();
  const where: Prisma.StockBalanceWhereInput = { warehouseId: { in: scope.warehouseIds }, qtyOnHand: { gt: 0 } };
  guard(await db.stockBalance.count({ where }));
  const rows = await db.stockBalance.findMany({
    where,
    orderBy: [{ warehouse: { code: "asc" } }, { sku: { code: "asc" } }, { bin: { code: "asc" } }],
    include: {
      warehouse: { select: { code: true, businessUnit: { select: { code: true } } } },
      sku: { select: { code: true, name: true, baseUom: true } },
      bin: { select: { code: true } },
      batch: { select: { batchNo: true, expiryDate: true, isDefault: true } },
    },
  });
  return {
    name: "Stock on hand",
    columns: [
      { header: "Unit", width: 8 }, { header: "Warehouse", width: 12 }, { header: "SKU", width: 18 }, { header: "Name", width: 36 }, { header: "UoM", width: 7 },
      { header: "Bin", width: 14 }, { header: "Lot", width: 16 }, { header: "Expiry", kind: "date" }, { header: "Status", width: 12 },
      { header: "On hand", kind: "quantity" }, { header: "Allocated", kind: "quantity" }, { header: "Available", kind: "quantity" },
    ],
    rows: rows.map((r) => [
      r.warehouse.businessUnit.code, r.warehouse.code, r.sku.code, r.sku.name, r.sku.baseUom, r.bin.code, r.batch.isDefault ? "" : r.batch.batchNo, r.batch.expiryDate,
      r.status, num(r.qtyOnHand), num(r.qtyAllocated), r.qtyOnHand.sub(r.qtyAllocated).toNumber(),
    ]),
  };
}

async function movementSheet(scope: ReportScope): Promise<Sheet> {
  const db = getDb();
  const where: Prisma.StockLedgerWhereInput = {
    warehouseId: { in: scope.warehouseIds },
    occurredAt: { gte: diliDayRange(scope.fromKey).from, lte: diliDayRange(scope.toKey).to },
  };
  guard(await db.stockLedger.count({ where }));
  const rows = await db.stockLedger.findMany({
    where,
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    include: {
      warehouse: { select: { code: true, businessUnit: { select: { code: true } } } },
      sku: { select: { code: true, name: true } },
      bin: { select: { code: true } },
      batch: { select: { batchNo: true, isDefault: true } },
    },
  });
  return {
    name: "Stock movements",
    columns: [
      { header: "Time (Dili)", width: 20 }, { header: "Unit", width: 8 }, { header: "Warehouse", width: 12 }, { header: "SKU", width: 18 }, { header: "Name", width: 32 },
      { header: "Bin", width: 14 }, { header: "Lot", width: 16 }, { header: "Movement", width: 18 }, { header: "Status", width: 12 }, { header: "Quantity", kind: "quantity" },
      { header: "Unit cost", kind: "number", width: 12 }, { header: "Value", kind: "money" }, { header: "Reference", width: 20 },
    ],
    rows: rows.map((r) => [
      formatDiliStamp(r.occurredAt), r.warehouse.businessUnit.code, r.warehouse.code, r.sku.code, r.sku.name, r.bin?.code ?? "", r.batch.isDefault ? "" : r.batch.batchNo,
      r.movementType, r.stockStatus, num(r.qtyChange), num(r.unitCost), num(r.valueChange), r.referenceNo ?? "",
    ]),
  };
}

async function valuationSheet(scope: ReportScope): Promise<Sheet> {
  const db = getDb();
  const where: Prisma.InventoryValuationWhereInput = { warehouseId: { in: scope.warehouseIds }, qtyOnHand: { gt: 0 } };
  guard(await db.inventoryValuation.count({ where }));
  const rows = await db.inventoryValuation.findMany({
    where,
    orderBy: [{ warehouse: { code: "asc" } }, { sku: { code: "asc" } }],
    include: { warehouse: { select: { code: true, businessUnit: { select: { code: true, currency: true } } } }, sku: { select: { code: true, name: true, costingMethod: true } } },
  });
  return {
    name: "Inventory value",
    columns: [
      { header: "Unit", width: 8 }, { header: "Warehouse", width: 12 }, { header: "SKU", width: 18 }, { header: "Name", width: 36 }, { header: "Costing", width: 16 },
      { header: "Quantity", kind: "quantity" }, { header: "Average unit cost", kind: "number", width: 16 }, { header: "Value", kind: "money", width: 14 }, { header: "Currency", width: 9 },
    ],
    rows: rows.map((r) => [
      r.warehouse.businessUnit.code, r.warehouse.code, r.sku.code, r.sku.name, r.sku.costingMethod, num(r.qtyOnHand), num(r.avgUnitCost), num(r.totalValue), r.warehouse.businessUnit.currency,
    ]),
  };
}

async function journalSheet(scope: ReportScope): Promise<Sheet> {
  const db = getDb();
  const where: Prisma.JournalLineWhereInput = {
    journalEntry: {
      businessUnitId: { in: scope.unitIds },
      // Entries of the selected warehouses, and the unit-level ones (settlements) of the selected units.
      OR: [{ warehouseId: { in: scope.warehouseIds } }, { warehouseId: null }],
      entryDate: { gte: new Date(`${scope.fromKey}T00:00:00Z`), lte: new Date(`${scope.toKey}T00:00:00Z`) },
    },
  };
  guard(await db.journalLine.count({ where }));
  const codes = await unitCodes();
  const rows = await db.journalLine.findMany({
    where,
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { journalEntry: { entryNumber: "asc" } }, { lineNo: "asc" }],
    include: { journalEntry: { include: { warehouse: { select: { code: true } } } }, sku: { select: { code: true } } },
  });
  return {
    name: "Journal entries",
    columns: [
      { header: "Date", kind: "date" }, { header: "Entry", width: 18 }, { header: "Unit", width: 8 }, { header: "Type", width: 22 }, { header: "Status", width: 10 },
      { header: "Warehouse", width: 12 }, { header: "Reference", width: 20 }, { header: "Counterparty unit", width: 10 }, { header: "Channel", width: 14 }, { header: "Order", width: 18 },
      { header: "Account", width: 10 }, { header: "Account name", width: 28 }, { header: "Debit", kind: "money" }, { header: "Credit", kind: "money" },
      { header: "SKU", width: 18 }, { header: "Description", width: 40 }, { header: "Posted as", width: 16 },
    ],
    rows: rows.map((l) => {
      const e = l.journalEntry;
      return [
        e.entryDate, e.entryNumber, codes.get(e.businessUnitId) ?? "", e.type, e.status, e.warehouse?.code ?? "", e.referenceNo ?? "",
        e.counterpartyUnitId ? (codes.get(e.counterpartyUnitId) ?? "") : "", e.channelCode ?? "", e.orderNumber ?? "",
        l.accountCode, l.accountName ?? "", num(l.debit), num(l.credit), l.sku?.code ?? "", l.description ?? e.description ?? "", e.externalJournalId ?? "",
      ];
    }),
  };
}

async function interUnitSheet(scope: ReportScope): Promise<Sheet> {
  const db = getDb();
  const balances = await interUnitBalances(db, scope.unitIds);
  const codes = await unitCodes();
  return {
    name: "Inter-unit balances",
    columns: [
      { header: "Unit", width: 8 }, { header: "Counterparty unit", width: 10 }, { header: "Receivable", kind: "money", width: 14 }, { header: "Payable", kind: "money", width: 14 },
      { header: "Net (receivable - payable)", kind: "money", width: 18 },
    ],
    rows: balances.map((b) => [codes.get(b.unitId) ?? "", codes.get(b.counterpartyId) ?? "", num(b.receivable), num(b.payable), b.receivable.sub(b.payable).toNumber()]),
  };
}
