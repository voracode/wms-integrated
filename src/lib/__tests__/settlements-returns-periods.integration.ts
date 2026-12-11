/**
 * Business units, phase 6, tried against a real PostgreSQL: returns to the selling unit, shortages and claims,
 * payments between units, month-end close, channel listing import and the per-unit Excel exports.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createJournalEntry, getGlAccounts, INTER_UNIT_MARKUP_KEY } from "../accounting";
import { toDiliDateKey } from "../datetime";
import { getDb } from "../db";
import { DomainError, type Actor } from "../domain";
import { interUnitBalances, interUnitStatement, recordSettlement, settlementLimit } from "../finance/intercompany";
import { closePeriod, reopenLatestPeriod } from "../finance/periods";
import { postMovement } from "../inventory/posting";
import {
  approveTransfer, closeTransferShort, createReturnTransfer, createTransfer, decideTransferClaim, receiveTransfer, returnableLines, shipTransfer,
} from "../inventory/transfers";
import { valuationReceive } from "../inventory/valuation";
import { parseListingText, upsertListings } from "../master-data/listings";
import { buildReport } from "../reports/unit-exports";
import { buildXlsx } from "../xlsx";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string; code: string };
let brd: { id: string; code: string };
let lic: { id: string; code: string };
let admin: Actor;
let auditor: Actor;
let categoryId: string;
let dil: { id: string; code: string };
let bcu: { id: string; code: string };
let brdDil: { id: string; code: string };
let dilBin: { id: string; code: string };
let bcuBin: { id: string; code: string };
let brdBin: { id: string; code: string };
let previousMarkup: unknown;
const closesCreated: string[] = [];

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof DomainError && error.code === code);
}

async function newSku(unitId: string, code: string) {
  const sku = await db.sku.create({ data: { code, name: `Phase 6 ${code}`, categoryId, businessUnitId: unitId } });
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

async function ship(from: string, to: string, skuId: string, qty: number) {
  const { id } = await createTransfer(admin, { fromWarehouseId: from, toWarehouseId: to, notes: null, submit: true, lines: [{ skuId, qty }] });
  await approveTransfer(admin, id);
  await shipTransfer(admin, id);
  const [line] = await db.stockTransferLine.findMany({ where: { transferId: id } });
  return { id, lineId: line!.id };
}

/** Debit and credit of one account in the journals of a reference, in one unit's books. */
async function booked(referenceId: string, unitId: string, account: string, type?: string) {
  const lines = await db.journalLine.findMany({
    where: { accountCode: account, journalEntry: { referenceId, businessUnitId: unitId, ...(type ? { type: type as never } : {}) } },
  });
  return {
    debit: lines.reduce((s, l) => s + l.debit.toNumber(), 0),
    credit: lines.reduce((s, l) => s + l.credit.toNumber(), 0),
  };
}

async function pairBalance(unitId: string, otherId: string) {
  const row = (await interUnitBalances(db, [unitId])).find((b) => b.counterpartyId === otherId);
  return { receivable: row?.receivable.toNumber() ?? 0, payable: row?.payable.toNumber() ?? 0 };
}

beforeAll(async () => {
  vrk = await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true, code: true } });
  brd = await db.businessUnit.findUniqueOrThrow({ where: { code: "BRD" }, select: { id: true, code: true } });
  lic = await db.businessUnit.findUniqueOrThrow({ where: { code: "LIC" }, select: { id: true, code: true } });
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds: [] };
  auditor = { ...admin, role: "FINANCE_AUDITOR" };
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  bcu = await db.warehouse.findUniqueOrThrow({ where: { code: "BCU" }, select: { id: true, code: true } });
  brdDil = await db.warehouse.findUniqueOrThrow({ where: { code: "BRD-DIL" }, select: { id: true, code: true } });
  dilBin = await storageBin(dil.id);
  bcuBin = await storageBin(bcu.id);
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

describe("returns to the selling unit", () => {
  it("sends goods back at the transfer price and restores the seller's stock at its original cost", async () => {
    const item = await newSku(vrk.id, `RT-${uid}`);
    await newSku(brd.id, `RT-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 100, unitCost: "2.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 40);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 40, binCode: brdBin.code }]);
    const before = await pairBalance(vrk.id, brd.id);

    const [returnable] = await returnableLines(sale.id);
    expect(returnable!.returnable.toString()).toBe("40");
    const ret = await createReturnTransfer(admin, sale.id, { notes: "wrong colour", lines: [{ lineId: sale.lineId, qty: 10, stockStatus: "AVAILABLE" }] });
    const created = await db.stockTransfer.findUniqueOrThrow({ where: { id: ret.id }, include: { lines: true } });
    expect([created.returnOfId, created.fromWarehouseId, created.toWarehouseId, created.status]).toEqual([sale.id, brdDil.id, dil.id, "REQUESTED"]);
    expect(created.lines[0]!.unitPrice!.toString()).toBe("2.2");

    // No more than what is left to return.
    await rejects(createReturnTransfer(admin, sale.id, { notes: null, lines: [{ lineId: sale.lineId, qty: 31, stockStatus: "AVAILABLE" }] }), "returnExceedsReceived");
    // A return is not itself returnable.
    await rejects(createReturnTransfer(admin, ret.id, { notes: null, lines: [{ lineId: created.lines[0]!.id, qty: 1, stockStatus: "AVAILABLE" }] }), "returnNotAllowed");

    await approveTransfer(admin, ret.id);
    await shipTransfer(admin, ret.id);
    // The buyer takes the goods off its books and owes 22 less.
    expect(await booked(ret.id, brd.id, "2150", "INTER_UNIT_RETURN")).toEqual({ debit: 22, credit: 0 });
    expect((await booked(ret.id, brd.id, "1300", "INTER_UNIT_RETURN")).credit).toBe(22);

    await receiveTransfer(admin, ret.id, [{ lineId: created.lines[0]!.id, qty: 10, binCode: dilBin.code }]);
    // The seller takes the goods back at what they cost it, and reverses the sale.
    expect(await booked(ret.id, vrk.id, "1300", "INTER_UNIT_RETURN")).toEqual({ debit: 20, credit: 0 });
    expect(await booked(ret.id, vrk.id, "5000", "INTER_UNIT_RETURN")).toEqual({ debit: 0, credit: 20 });
    expect(await booked(ret.id, vrk.id, "4100", "INTER_UNIT_RETURN")).toEqual({ debit: 22, credit: 0 });
    expect(await booked(ret.id, vrk.id, "1350", "INTER_UNIT_RETURN")).toEqual({ debit: 0, credit: 22 });
    const value = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: item.id } } });
    expect([value.qtyOnHand.toString(), value.totalValue.toString()]).toEqual(["70", "140"]);

    const after = await pairBalance(vrk.id, brd.id);
    expect(after.receivable).toBeCloseTo(before.receivable - 22, 2);
    expect((await returnableLines(sale.id))[0]!.returnable.toString()).toBe("30");
  });
});

describe("shortages and claims", () => {
  it("lets the seller accept a claim: the seller credits the missing goods", async () => {
    const item = await newSku(vrk.id, `CA-${uid}`);
    await newSku(brd.id, `CA-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "5.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 10);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 6, binCode: brdBin.code }]);

    const claim = await closeTransferShort(admin, sale.id, "four cartons lost");
    expect(claim.status).toBe("OPEN");
    const transfer = await db.stockTransfer.findUniqueOrThrow({ where: { id: sale.id }, include: { lines: true } });
    expect(transfer.status).toBe("RECEIVED");
    expect(transfer.lines[0]!.qtyMissing.toString()).toBe("4");
    expect((await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } })).value.toString()).toBe("22");
    // Nothing left to declare missing.
    await expect(closeTransferShort(admin, sale.id, null)).rejects.toBeInstanceOf(DomainError);

    await decideTransferClaim(admin, claim.claimId, true, "carrier's fault, we pay");
    expect((await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } })).status).toBe("ACCEPTED");
    expect(await booked(claim.claimId, vrk.id, "4100", "INTER_UNIT_CLAIM")).toEqual({ debit: 22, credit: 0 });
    expect(await booked(claim.claimId, vrk.id, "1350", "INTER_UNIT_CLAIM")).toEqual({ debit: 0, credit: 22 });
    expect(await db.journalEntry.count({ where: { referenceId: claim.claimId, businessUnitId: brd.id } })).toBe(0);
    // A claim is decided once.
    await expect(decideTransferClaim(admin, claim.claimId, false, null)).rejects.toBeInstanceOf(DomainError);
  });

  it("lets the seller reject a claim: the buyer pays for the goods as delivered", async () => {
    const item = await newSku(vrk.id, `CR-${uid}`);
    await newSku(brd.id, `CR-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "5.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 10);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 8, binCode: brdBin.code }]);
    const claim = await closeTransferShort(admin, sale.id, null);

    await decideTransferClaim(admin, claim.claimId, false, "signed for in full");
    expect((await db.transferClaim.findUniqueOrThrow({ where: { id: claim.claimId } })).status).toBe("REJECTED");
    expect(await booked(claim.claimId, brd.id, "5900", "INTER_UNIT_CLAIM")).toEqual({ debit: 11, credit: 0 });
    expect(await booked(claim.claimId, brd.id, "2150", "INTER_UNIT_CLAIM")).toEqual({ debit: 0, credit: 11 });
    // Both books now agree on the whole sale: 10 × 5.50.
    const sold = await booked(sale.id, vrk.id, "1350");
    const owed = (await booked(sale.id, brd.id, "2150")).credit + 11;
    expect(sold.debit).toBe(55);
    expect(owed).toBe(55);
  });

  it("writes a shortage between a unit's own warehouses off at cost at once", async () => {
    const item = await newSku(vrk.id, `CI-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 5, unitCost: "3.0000" });
    const move = await ship(dil.id, bcu.id, item.id, 5);
    await receiveTransfer(admin, move.id, [{ lineId: move.lineId, qty: 3, binCode: bcuBin.code }]);
    const claim = await closeTransferShort(admin, move.id, null);
    expect(claim.status).toBe("ACCEPTED");
    const lines = await db.journalLine.findMany({ where: { journalEntry: { referenceId: claim.claimId } } });
    expect(lines.map((l) => [l.accountCode, l.debit.toString(), l.credit.toString()]).sort()).toEqual([["1300", "0", "6"], ["5900", "6", "0"]]);
  });
});

describe("settlements", () => {
  it("records a payment in both units' books and refuses more than is owed", async () => {
    const item = await newSku(vrk.id, `ST-${uid}`);
    await newSku(brd.id, `ST-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "10.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 10);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 10, binCode: brdBin.code }]);

    const limit = await settlementLimit(db, "PAYMENT", brd.id, vrk.id);
    expect(limit.toNumber()).toBeGreaterThanOrEqual(110);
    const sellerBefore = await pairBalance(vrk.id, brd.id);
    const buyerBefore = await pairBalance(brd.id, vrk.id);

    await rejects(recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: limit.toNumber() + 1 }), "settlementExceedsBalance");
    await rejects(recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: brd.id, amount: 1 }), "settlementSameUnit");
    await rejects(recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 1, settledOn: "2999-01-01" }), "settlementDateInvalid");
    await expect(recordSettlement(auditor, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 1 })).rejects.toThrow();

    const paid = await recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 100, reference: `BANK-${uid}` });
    expect(paid.settlementNumber).toMatch(/^PAY-/);
    expect(await booked(paid.id, brd.id, "2150")).toEqual({ debit: 100, credit: 0 });
    expect(await booked(paid.id, brd.id, "1000")).toEqual({ debit: 0, credit: 100 });
    expect(await booked(paid.id, vrk.id, "1000")).toEqual({ debit: 100, credit: 0 });
    expect(await booked(paid.id, vrk.id, "1350")).toEqual({ debit: 0, credit: 100 });
    expect((await pairBalance(vrk.id, brd.id)).receivable).toBeCloseTo(sellerBefore.receivable - 100, 2);
    expect((await pairBalance(brd.id, vrk.id)).payable).toBeCloseTo(buyerBefore.payable - 100, 2);

    // The statement shows the payment and ends at the balance.
    const today = toDiliDateKey(new Date());
    const statement = await interUnitStatement(vrk.id, brd.id, { fromKey: today, toKey: today });
    expect(statement.rows.some((r) => r.referenceNo === paid.settlementNumber && r.receivable.toNumber() === -100)).toBe(true);
    expect(statement.closing.receivable.toNumber()).toBeCloseTo((await pairBalance(vrk.id, brd.id)).receivable, 2);
  });

  it("nets mutual debts only as far as both exist", async () => {
    const limit = await settlementLimit(db, "NETTING", vrk.id, brd.id);
    await rejects(recordSettlement(admin, { kind: "NETTING", payerUnitId: vrk.id, payeeUnitId: brd.id, amount: limit.toNumber() + 0.01 }), "settlementExceedsBalance");
  });
});

describe("month-end close", () => {
  const lastMonth = () => {
    const today = toDiliDateKey(new Date());
    const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  };

  it("locks a closed month of one unit against new journal entries, and reopens it", async () => {
    const month = lastMonth();
    await rejects(closePeriod(admin, { businessUnitId: lic.id, month: toDiliDateKey(new Date()).slice(0, 7) }), "periodNotEnded");
    await expect(closePeriod(auditor, { businessUnitId: lic.id, month })).rejects.toThrow();

    const closed = await closePeriod(admin, { businessUnitId: lic.id, month, notes: "test close" });
    closesCreated.push((await db.accountingPeriodClose.findFirstOrThrow({ where: { businessUnitId: lic.id, periodEnd: new Date(`${closed.periodEnd}T00:00:00Z`) } })).id);
    await rejects(closePeriod(admin, { businessUnitId: lic.id, month }), "periodAlreadyClosed");

    const inClosedMonth = new Date(`${closed.periodEnd}T03:00:00Z`);
    const entry = async () =>
      db.$transaction(async (tx) => {
        const gl = await getGlAccounts(tx);
        await createJournalEntry(tx, {
          type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: randomUUID(), referenceNo: `T-${uid}`, description: "test",
          businessUnitId: lic.id, counterpartyUnitId: vrk.id, at: inClosedMonth,
          lines: [{ account: gl.cash, debit: 1 }, { account: gl.intercompanyReceivable, credit: 1 }],
        });
        throw new Error("rollback");
      });
    await rejects(entry(), "periodClosed");
    // The database refuses it too, whatever the application does: an entry of today moved into the closed month.
    await expect(
      db.$transaction(async (tx) => {
        const gl = await getGlAccounts(tx);
        const made = await createJournalEntry(tx, {
          type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: randomUUID(), referenceNo: `T-${uid}`, description: "test",
          businessUnitId: lic.id, counterpartyUnitId: vrk.id,
          lines: [{ account: gl.cash, debit: 1 }, { account: gl.intercompanyReceivable, credit: 1 }],
        });
        await tx.$executeRaw`UPDATE "journal_entries" SET "entryDate" = ${new Date(`${closed.periodEnd}T00:00:00Z`)}::date WHERE "id" = ${made.id}::uuid`;
      }),
    ).rejects.toThrow(/closed through/);
    // Other units are not affected.
    const otherUnit = await db.accountingPeriodClose.count({ where: { businessUnitId: vrk.id, periodEnd: { gte: new Date(`${closed.periodEnd}T00:00:00Z`) } } });
    expect(otherUnit).toBe(0);

    await rejects(reopenLatestPeriod(admin, lic.id, "  "), "reasonRequired");
    await reopenLatestPeriod(admin, lic.id, "late invoice");
    await expect(entry()).rejects.toThrow("rollback");
  });
});

describe("channel listings", () => {
  it("imports listings all or nothing, and lets two rows swap their external codes", async () => {
    const a = await newSku(brd.id, `LA-${uid}`);
    const b = await newSku(brd.id, `LB-${uid}`);
    const channel = await db.salesChannel.create({ data: { code: `ML-${uid}`, name: "Test store", type: "ECOMMERCE", businessUnitId: brd.id } });

    const rows = parseListingText(`external_sku,sku\nEXT-A-${uid},${a.code}\n"EXT-B-${uid}",${b.code},L-2,yes`);
    expect(rows).toHaveLength(2);
    const first = await upsertListings(admin, channel.id, rows, "UI");
    expect([first.created, first.updated, first.unchanged]).toEqual([2, 0, 0]);
    expect((await upsertListings(admin, channel.id, rows, "UI")).unchanged).toBe(2);

    await upsertListings(admin, channel.id, parseListingText(`EXT-B-${uid},${a.code}\nEXT-A-${uid},${b.code}`), "UI");
    const listings = await db.channelListing.findMany({ where: { salesChannelId: channel.id }, include: { sku: { select: { code: true } } } });
    expect(Object.fromEntries(listings.map((l) => [l.externalSku, l.sku.code]))).toEqual({ [`EXT-B-${uid}`]: a.code, [`EXT-A-${uid}`]: b.code });

    await rejects(upsertListings(admin, channel.id, parseListingText(`EXT-C-${uid},NOPE-${uid}`), "UI"), "listingSkuUnknown");
    await rejects(upsertListings(admin, channel.id, parseListingText(`EXT-D-${uid},${a.code}\nEXT-D-${uid},${b.code}`), "UI"), "listingDuplicateRow");
    await rejects(upsertListings(admin, channel.id, [], "UI"), "listingsEmpty");
    // A SKU of another unit is unknown to this channel.
    const foreign = await newSku(vrk.id, `LF-${uid}`);
    await rejects(upsertListings(admin, channel.id, parseListingText(`EXT-E-${uid},${foreign.code}`), "UI"), "listingSkuUnknown");
    expect(await db.channelListing.count({ where: { salesChannelId: channel.id } })).toBe(2);
  });
});

describe("unit exports", () => {
  it("builds journal and balance sheets for one unit only, as a readable workbook", async () => {
    const today = toDiliDateKey(new Date());
    const [journals] = await buildReport("journals", { unitIds: [vrk.id], warehouseIds: [dil.id], fromKey: today, toKey: today });
    expect(journals!.rows.length).toBeGreaterThan(0);
    expect(journals!.rows.every((r) => r[2] === "VRK")).toBe(true);
    expect(journals!.rows.some((r) => r[7] === "BRD")).toBe(true);

    const [balances] = await buildReport("interUnit", { unitIds: [brd.id], warehouseIds: [brdDil.id], fromKey: today, toKey: today });
    expect(balances!.rows.every((r) => r[0] === "BRD")).toBe(true);

    const file = buildXlsx([journals!, balances!]);
    expect(file.subarray(0, 2).toString()).toBe("PK");
    // The first sheet's XML inflates and names its header.
    const name = "xl/worksheets/sheet1.xml";
    const at = file.indexOf(Buffer.from(name));
    const header = at - 30;
    const compressed = file.readUInt32LE(header + 18);
    const extra = file.readUInt16LE(header + 28);
    const xml = inflateRawSync(file.subarray(at + name.length + extra, at + name.length + extra + compressed)).toString("utf8");
    expect(xml).toContain("Counterparty unit");
  });
});

describe("review fixes", () => {
  it("receives and counts a return taken from two bins of the lot", async () => {
    const item = await newSku(vrk.id, `RB-${uid}`);
    const twin = await newSku(brd.id, `RB-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "4.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 10);
    const otherBin = await db.bin.findFirstOrThrow({
      where: { warehouseId: brdDil.id, status: "ACTIVE", id: { not: brdBin.id }, sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
      select: { code: true },
    });
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 5, binCode: brdBin.code }]);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 5, binCode: otherBin.code }]);

    const ret = await createReturnTransfer(admin, sale.id, { notes: null, lines: [{ lineId: sale.lineId, qty: 10, stockStatus: "AVAILABLE" }] });
    await approveTransfer(admin, ret.id);
    await shipTransfer(admin, ret.id);
    const lines = await db.stockTransferLine.findMany({ where: { transferId: ret.id }, orderBy: { lineNo: "asc" } });
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.returnOfLineId === sale.lineId && l.toSkuId === item.id && l.stockStatus === "AVAILABLE")).toBe(true);
    // Nothing more can go back, and the seller can receive every part.
    expect((await returnableLines(sale.id))[0]!.returnable.toString()).toBe("0");
    await receiveTransfer(admin, ret.id, lines.map((l) => ({ lineId: l.id, qty: l.qtyShipped.toNumber(), binCode: dilBin.code })));
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id: ret.id } })).status).toBe("RECEIVED");
    expect(await booked(ret.id, vrk.id, "1350", "INTER_UNIT_RETURN")).toEqual({ debit: 0, credit: 44 });
    expect(twin.id).toBeTruthy();
  });

  it("keeps a journal entry in the unit it was booked in when it is updated", async () => {
    const entry = await db.journalEntry.findFirstOrThrow({ where: { businessUnitId: vrk.id, warehouseId: { not: null } }, select: { id: true } });
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "journal_entries" SET "businessUnitId" = ${brd.id}::uuid WHERE "id" = ${entry.id}::uuid`;
        const after = await tx.journalEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { businessUnitId: true } });
        expect(after.businessUnitId).toBe(vrk.id);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
  });

  it("keeps a unit-limited admin out of other units' books", async () => {
    const limited: Actor = { ...admin, allBusinessUnits: false, allWarehouses: false, businessUnitIds: [brd.id] };
    await rejects(recordSettlement(limited, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 1 }), "forbidden");
    await rejects(closePeriod(limited, { businessUnitId: lic.id, month: "2026-01" }), "forbidden");
    await rejects(reopenLatestPeriod(limited, lic.id, "x"), "forbidden");
  });

  it("refunds an overpayment, takes cents exactly and refuses impossible dates", async () => {
    const item = await newSku(vrk.id, `OP-${uid}`);
    await newSku(brd.id, `OP-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: item.id, batchId: item.defaultBatchId, qty: 10, unitCost: "10.0000" });
    const sale = await ship(dil.id, brdDil.id, item.id, 10);
    await receiveTransfer(admin, sale.id, [{ lineId: sale.lineId, qty: 10, binCode: brdBin.code }]);

    await rejects(recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 1, settledOn: "2026-02-31" }), "settlementDateInvalid");
    // 19.99 is a valid amount (19.99 * 100 is not 1999 in floating point).
    await recordSettlement(admin, { kind: "PAYMENT", payerUnitId: brd.id, payeeUnitId: vrk.id, amount: 19.99 });
    // An overpayment between two units (the second paid 50 it did not owe), booked as the payment flow would: the first
    // now owes the second 50, which a payment the other way must be able to refund. A pair of its own, with no history:
    // a limit is never negative, so what other suites leave owing between the seeded units would shrink the refund.
    const unit = (letter: string) => db.businessUnit.create({ data: { code: `${letter}${uid.slice(0, 7)}`, name: `Overpayment ${letter}`, legalName: `Overpayment ${letter} Lda`, currency: "USD" }, select: { id: true } });
    const [payer, payee] = [await unit("P"), await unit("Q")];
    expect((await settlementLimit(db, "PAYMENT", payer.id, payee.id)).toNumber()).toBe(0);
    await db.$transaction(async (tx) => {
      const gl = await getGlAccounts(tx);
      const base = { type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: randomUUID(), referenceNo: `OVER-${uid}`, description: "overpayment" } as const;
      await createJournalEntry(tx, { ...base, businessUnitId: payee.id, counterpartyUnitId: payer.id, lines: [{ account: gl.intercompanyPayable, debit: 50 }, { account: gl.cash, credit: 50 }] });
      await createJournalEntry(tx, { ...base, businessUnitId: payer.id, counterpartyUnitId: payee.id, lines: [{ account: gl.cash, debit: 50 }, { account: gl.intercompanyReceivable, credit: 50 }] });
    });
    expect((await settlementLimit(db, "PAYMENT", payer.id, payee.id)).toNumber()).toBe(50);
    const paid = await recordSettlement(admin, { kind: "PAYMENT", payerUnitId: payer.id, payeeUnitId: payee.id, amount: 50 });
    expect(await booked(paid.id, payer.id, "1350")).toEqual({ debit: 50, credit: 0 });
    expect(await booked(paid.id, payee.id, "2150")).toEqual({ debit: 0, credit: 50 });
    expect((await settlementLimit(db, "PAYMENT", payer.id, payee.id)).toNumber()).toBe(0);
    await db.businessUnit.updateMany({ where: { id: { in: [payer.id, payee.id] } }, data: { isActive: false } });
  });
});