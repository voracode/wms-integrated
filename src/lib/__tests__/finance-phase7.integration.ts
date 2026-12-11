/**
 * Business units, phase 7, tried against a real PostgreSQL: returns priced to the cent, separation of duties on claims,
 * the finance webhook events, the statement cap, chunked workbooks and the group finance trend.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Prisma } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts, INTER_UNIT_MARKUP_KEY } from "../accounting";
import { toDiliDateKey } from "../datetime";
import { getDb } from "../db";
import { DomainError, type Actor } from "../domain";
import { groupFinanceTrend, trailingMonths } from "../finance/dashboard";
import { planUnitMove } from "../admin/unit-moves";
import { interUnitStatement, recordSettlement } from "../finance/intercompany";
import { closePeriod, reopenLatestPeriod } from "../finance/periods";
import { postMovement } from "../inventory/posting";
import {
  approveTransfer, closeTransferShort, createReturnTransfer, createTransfer, decideTransferClaim, receiveTransfer, shipTransfer,
} from "../inventory/transfers";
import { valuationReceive } from "../inventory/valuation";
import { buildXlsx } from "../xlsx";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string; code: string };
let brd: { id: string; code: string };
let lic: { id: string; code: string };
let ttd: { id: string; code: string };
let admin: Actor;
let manager: Actor;
let categoryId: string;
let dil: { id: string; code: string };
let brdDil: { id: string; code: string };
let dilBin: { id: string; code: string };
let brdBin: { id: string; code: string };
let previousMarkup: unknown;
const closesCreated: string[] = [];

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof DomainError && error.code === code);
}

async function newSku(unitId: string, code: string) {
  const sku = await db.sku.create({ data: { code, name: `Phase 7 ${code}`, categoryId, businessUnitId: unitId } });
  const batch = await db.batch.create({ data: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true } });
  return { ...sku, defaultBatchId: batch.id };
}

async function stockUp(input: { warehouseId: string; binId: string; skuId: string; batchId: string; qty: number; unitCost: string }) {
  await db.$transaction(async (tx) => {
    const item = await tx.sku.findUniqueOrThrow({ where: { id: input.skuId } });
    await valuationReceive(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: item.costingMethod, batchId: input.batchId, qty: input.qty, unitCost: input.unitCost, receivedAt: new Date() });
    await postMovement(tx, {
      warehouseId: input.warehouseId, binId: input.binId, skuId: input.skuId, batchId: input.batchId, status: "AVAILABLE",
      qty: input.qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost: input.unitCost,
    });
  });
}

const storageBin = (warehouseId: string) =>
  db.bin.findFirstOrThrow({
    where: { warehouseId, status: "ACTIVE", sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
    orderBy: { code: "desc" },
    select: { id: true, code: true },
  });

async function ship(actor: Actor, from: string, to: string, skuId: string, qty: number) {
  const { id } = await createTransfer(actor, { fromWarehouseId: from, toWarehouseId: to, notes: null, submit: true, lines: [{ skuId, qty }] });
  await approveTransfer(admin, id);
  await shipTransfer(admin, id);
  const line = await db.stockTransferLine.findFirstOrThrow({ where: { transferId: id } });
  return { id, lineId: line.id, lineValue: line.lineValue!, unitPrice: line.unitPrice! };
}

/** Return `qty` of a sale line in a transfer of its own, and ship it. */
async function returnPart(saleId: string, lineId: string, qty: number) {
  const ret = await createReturnTransfer(admin, saleId, { notes: null, lines: [{ lineId, qty, stockStatus: "AVAILABLE" }] });
  await approveTransfer(admin, ret.id);
  await shipTransfer(admin, ret.id);
  return db.stockTransferLine.findFirstOrThrow({ where: { transferId: ret.id }, select: { transferId: true, lineValue: true } });
}

async function booked(referenceId: string, unitId: string, account: string) {
  const lines = await db.journalLine.findMany({ where: { accountCode: account, journalEntry: { referenceId, businessUnitId: unitId } } });
  return lines.reduce((s, l) => s.add(l.debit).sub(l.credit), new Prisma.Decimal(0));
}

const events = (aggregateId: string, eventType: string) =>
  db.outboxEvent.findMany({ where: { aggregateId, eventType }, orderBy: { dedupeKey: "asc" }, select: { businessUnitId: true, payload: true, dedupeKey: true } });

const lastMonth = () => {
  const today = toDiliDateKey(new Date());
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

beforeAll(async () => {
  const unit = (code: string) => db.businessUnit.findUniqueOrThrow({ where: { code }, select: { id: true, code: true } });
  [vrk, brd, lic, ttd] = await Promise.all([unit("VRK"), unit("BRD"), unit("LIC"), unit("TTD")]);
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds: [] };
  // A warehouse manager who raises a claim (another person than the decider, unless the test says so).
  manager = { ...admin, id: randomUUID(), role: "WAREHOUSE_MANAGER" };
  await db.user.create({ data: { id: manager.id, email: `p7-${uid.toLowerCase()}@wms.local`, name: "Phase 7 manager", passwordHash: "x", role: "WAREHOUSE_MANAGER" } });
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  brdDil = await db.warehouse.findUniqueOrThrow({ where: { code: "BRD-DIL" }, select: { id: true, code: true } });
  dilBin = await storageBin(dil.id);
  brdBin = await storageBin(brdDil.id);
  previousMarkup = (await db.systemSetting.findUnique({ where: { key: INTER_UNIT_MARKUP_KEY } }))?.value;
  await db.systemSetting.upsert({ where: { key: INTER_UNIT_MARKUP_KEY }, update: { value: 10 }, create: { key: INTER_UNIT_MARKUP_KEY, value: 10 } });
});

afterAll(async () => {
  await db.accountingPeriodClose.deleteMany({ where: { id: { in: closesCreated } } });
  if (previousMarkup === undefined) await db.systemSetting.deleteMany({ where: { key: INTER_UNIT_MARKUP_KEY } });
  else await db.systemSetting.update({ where: { key: INTER_UNIT_MARKUP_KEY }, data: { value: previousMarkup as number } });
  await db.$disconnect();
});

describe("returns priced to the cent", () => {
  it("returns a whole line in single units for exactly what it was sold for", async () => {
    const item = await newSku(vrk.id, `RC-${uid}`);
    await newSku(brd.id, `RC-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 3, unitCost: "0.3030" });
    const sale = await ship(admin, dil.id, brdDil.id, item.id, 3);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 3, binCode: brdBin.code }]);
    // The case that used to leave a cent behind: three returns at the rounded unit price do not add up to the sale.
    expect(sale.unitPrice.toDecimalPlaces(2).mul(3).equals(sale.lineValue)).toBe(false);

    const parts = [];
    for (let i = 0; i < 3; i++) parts.push(await returnPart(sale.id, sale.lineId, 1));
    const total = parts.reduce((s, p) => s.add(p.lineValue!), new Prisma.Decimal(0));
    expect(total.toString()).toBe(sale.lineValue.toString());
    // The buyer's payable for the sale is taken down by exactly the same amount.
    let payable = new Prisma.Decimal(0);
    for (const p of parts) payable = payable.add(await booked(p.transferId, brd.id, "2150"));
    expect(payable.toString()).toBe(sale.lineValue.toString());
  });

  it("returns what arrived and claims what did not, together exactly the sale", async () => {
    const item = await newSku(vrk.id, `RS-${uid}`);
    await newSku(brd.id, `RS-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 3, unitCost: "0.3030" });
    const sale = await ship(admin, dil.id, brdDil.id, item.id, 3);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 2, binCode: brdBin.code }]);
    const claim = await closeTransferShort(admin, sale.id, null);
    const claimed = await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } });
    const a = await returnPart(sale.id, sale.lineId, 1);
    const b = await returnPart(sale.id, sale.lineId, 1);
    expect(a.lineValue!.add(b.lineValue!).add(claimed.value).toString()).toBe(sale.lineValue.toString());
  });
});

describe("claims: separation of duties and events", () => {
  it("does not let whoever raised a claim decide it, except a super admin", async () => {
    const item = await newSku(vrk.id, `SD-${uid}`);
    await newSku(brd.id, `SD-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 5, unitCost: "2.0000" });
    const sale = await ship(admin, dil.id, brdDil.id, item.id, 5);
    await receiveTransfer(manager, sale.id, [{ lineId: sale.lineId, qty: 4, binCode: brdBin.code }]);
    const claim = await closeTransferShort(manager, sale.id, "one carton missing");
    expect(claim.status).toBe("OPEN");

    // Raised: each unit of the transfer hears of it, through its own endpoints.
    const raised = await events(claim.claimId, "claim.raised");
    expect(raised.map((e) => e.businessUnitId).sort()).toEqual([vrk.id, brd.id].sort());
    expect(raised.map((e) => (e.payload as { side: string }).side).sort()).toEqual(["receiver", "sender"]);
    expect((raised[0]!.payload as { value: string }).value).toBe("2.20");
    // The receiving unit gets its own SKU code next to the sender's.
    expect((raised[0]!.payload as { lines: { sku: string; toSku?: string }[] }).lines[0]).toMatchObject({ sku: `SD-${uid}`, toSku: `SD-${uid}` });
    // While the claim is open, neither warehouse may change unit (the claim books into the transfer's units).
    const move = await planUnitMove(admin, "warehouse", brdDil.id, lic.id);
    expect(move.blockers.some((b) => b.code === "openDocuments")).toBe(true);

    await rejects(decideTransferClaim(manager, claim.claimId, true, null), "claimOwnDecision");
    expect((await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } })).status).toBe("OPEN");
    // Another approver may: here a super admin.
    await decideTransferClaim(admin, claim.claimId, false, "carrier signed for five");
    const decided = await events(claim.claimId, "claim.decided");
    expect(decided).toHaveLength(2);
    expect(decided.every((e) => (e.payload as { status: string; lossBorneBy: string }).status === "REJECTED")).toBe(true);
    expect((decided[0]!.payload as { lossBorneBy: string }).lossBorneBy).toBe("BRD");
  });

  it("lets a super admin decide a claim they raised themselves", async () => {
    const item = await newSku(vrk.id, `SA-${uid}`);
    await newSku(brd.id, `SA-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 2, unitCost: "1.0000" });
    const sale = await ship(admin, dil.id, brdDil.id, item.id, 2);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 1, binCode: brdBin.code }]);
    const claim = await closeTransferShort(admin, sale.id, null);
    await decideTransferClaim(admin, claim.claimId, true, null);
    expect((await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } })).status).toBe("ACCEPTED");
  });
});

describe("finance events", () => {
  it("announces a settlement to both units, each with its own side", async () => {
    // LIC is owed 5 by TTD (synthetic journals, so the test does not depend on transfers in transit).
    await db.$transaction(async (tx) => {
      const gl = await getGlAccounts(tx);
      const base = { type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: randomUUID(), referenceNo: `EV-${uid}`, description: "owed" } as const;
      await createJournalEntry(tx, { ...base, businessUnitId: lic.id, counterpartyUnitId: ttd.id, lines: [{ account: gl.intercompanyReceivable, debit: 5 }, { account: gl.cash, credit: 5 }] });
      await createJournalEntry(tx, { ...base, businessUnitId: ttd.id, counterpartyUnitId: lic.id, lines: [{ account: gl.cash, debit: 5 }, { account: gl.intercompanyPayable, credit: 5 }] });
    });
    const paid = await recordSettlement(admin, { kind: "PAYMENT", payerUnitId: ttd.id, payeeUnitId: lic.id, amount: 5, reference: `BANK-${uid}` });
    const announced = await events(paid.id, "settlement.recorded");
    expect(announced).toHaveLength(2);
    const byUnit = new Map(announced.map((e) => [e.businessUnitId, e.payload as Record<string, string>]));
    expect(byUnit.get(ttd.id)).toMatchObject({ side: "payer", businessUnit: "TTD", counterpartyUnit: "LIC", amount: "5.00", kind: "PAYMENT", reference: `BANK-${uid}` });
    expect(byUnit.get(lic.id)).toMatchObject({ side: "payee", businessUnit: "LIC", counterpartyUnit: "TTD", amount: "5.00" });
  });

  it("announces a month-end close and its reopening, and the trend shows the closing figure", async () => {
    const month = lastMonth();
    const before = await groupFinanceTrend([ttd.id], 6);
    expect(before.months[before.months.length - 1]).toBe(toDiliDateKey(new Date()).slice(0, 7));

    const closed = await closePeriod(admin, { businessUnitId: ttd.id, month, notes: null });
    const close = await db.accountingPeriodClose.findFirstOrThrow({ where: { businessUnitId: ttd.id, periodEnd: new Date(`${closed.periodEnd}T00:00:00Z`) } });
    closesCreated.push(close.id);
    const [announced] = await events(close.id, "period.closed");
    expect(announced!.businessUnitId).toBe(ttd.id);
    expect(announced!.payload).toMatchObject({ businessUnit: "TTD", closedThrough: closed.periodEnd, stockValue: closed.stockValue });

    const trend = await groupFinanceTrend([ttd.id], 6);
    const series = trend.byUnit.get(ttd.id)!;
    const previous = series[series.length - 2]!;
    expect(previous.closed).toBe(true);
    expect(previous.stock!.toFixed(2)).toBe(closed.stockValue);
    // The current month carries the live value; older months without a close stay blank.
    expect(series[series.length - 1]!.closed).toBe(false);
    expect(series[series.length - 1]!.stock).not.toBeNull();
    expect(series[0]!.stock).toBeNull();

    await reopenLatestPeriod(admin, ttd.id, "late invoice");
    const [reopened] = await events(close.id, "period.reopened");
    expect(reopened!.payload).toMatchObject({ businessUnit: "TTD", reopened: closed.periodEnd, reason: "late invoice" });
  });
});

describe("group finance trend", () => {
  it("counts the months back from today", () => {
    expect(trailingMonths("2026-01-15", 3)).toEqual(["2025-11", "2025-12", "2026-01"]);
    expect(trailingMonths("2026-12-31", 1)).toEqual(["2026-12"]);
  });

  it("follows the net intercompany position month by month", async () => {
    const before = await groupFinanceTrend([lic.id, ttd.id], 6);
    const last = before.months.length - 1;
    await db.$transaction(async (tx) => {
      const gl = await getGlAccounts(tx);
      const base = { type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: randomUUID(), referenceNo: `TR-${uid}`, description: "trend" } as const;
      await createJournalEntry(tx, { ...base, businessUnitId: lic.id, counterpartyUnitId: ttd.id, lines: [{ account: gl.intercompanyReceivable, debit: 7.25 }, { account: gl.cash, credit: 7.25 }] });
      await createJournalEntry(tx, { ...base, businessUnitId: ttd.id, counterpartyUnitId: lic.id, lines: [{ account: gl.cash, debit: 7.25 }, { account: gl.intercompanyPayable, credit: 7.25 }] });
    });
    const after = await groupFinanceTrend([lic.id, ttd.id], 6);
    const delta = (unitId: string, i: number) => after.byUnit.get(unitId)![i]!.net.sub(before.byUnit.get(unitId)![i]!.net).toNumber();
    expect(delta(lic.id, last)).toBe(7.25);
    expect(delta(ttd.id, last)).toBe(-7.25);
    // Earlier months are untouched.
    expect(delta(lic.id, last - 1)).toBe(0);
    // Units outside the scope are not listed.
    expect(after.units.map((u) => u.code)).toEqual(["LIC", "TTD"]);
  });

  it("caps a long statement and still closes on the full balance", async () => {
    const today = toDiliDateKey(new Date());
    const full = await interUnitStatement(lic.id, ttd.id, { fromKey: today, toKey: today });
    expect(full.truncated).toBe(false);
    expect(full.rows.length).toBeGreaterThan(1);
    const capped = await interUnitStatement(lic.id, ttd.id, { fromKey: today, toKey: today }, 1);
    expect(capped.truncated).toBe(true);
    expect(capped.rows).toHaveLength(1);
    expect(capped.closing.net.toString()).toBe(full.closing.net.toString());
  });
});

describe("lighter workbooks", () => {
  it("writes a sheet built in pieces as one well-formed worksheet", () => {
    const rows = Array.from({ length: 4500 }, (_, i) => [`row ${i}`, i, "1.25"]);
    const file = buildXlsx([{ name: "Big", columns: [{ header: "Name" }, { header: "N", kind: "number" }, { header: "Money", kind: "money" }], rows }]);
    const name = "xl/worksheets/sheet1.xml";
    const at = file.indexOf(Buffer.from(name));
    const header = at - 30;
    const compressed = file.readUInt32LE(header + 18);
    const extra = file.readUInt16LE(header + 28);
    const xml = inflateRawSync(file.subarray(at + name.length + extra, at + name.length + extra + compressed)).toString("utf8");
    expect(xml.match(/<row /g)).toHaveLength(4501);
    expect(xml).toContain(`<row r="4501"><c r="A4501" t="inlineStr"><is><t xml:space="preserve">row 4499</t></is></c>`);
    expect(xml.endsWith(`</sheetData><autoFilter ref="A1:C4501"/></worksheet>`)).toBe(true);
  });
});
