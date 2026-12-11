/**
 * End-to-end tests of the inbound domain against a real PostgreSQL:
 * PO → receiving (scan) → posting → QC → putaway, with the database's own
 * guarantees (CHECK constraints, append-only ledger, balanced journals) in play.
 *
 *   npm run test:integration
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dateOnlyFromToday } from "../../../../prisma/seed/context";
import { getDb } from "../../db";
import { DomainError, type Actor } from "../../domain";
import { InsufficientStockError, postMovement } from "../../inventory/posting";
import { createPurchaseOrder, cancelPurchaseOrder, closePurchaseOrder, releasePurchaseOrder } from "../purchase-orders";
import { completePutawayTask } from "../putaway";
import { decodeReason } from "../putaway-engine";
import { recordQc } from "../qc";
import { cancelGoodsReceipt, completeReceiving, removeReceiptSerial, scanReceive, setReceiptLineQty, startGoodsReceipt } from "../receiving";

const db = getDb();

let operator: Actor;
let controller: Actor;
let manager: Actor;
let outsider: Actor;
let dil: { id: string; code: string };
let supplierId: string;
const sku: Record<string, { id: string; code: string }> = {};
let waterCaseBarcode = "";
let waterUnitBarcode = "";

async function actorFor(email: string, override: Partial<Actor> = {}): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    allWarehouses: user.allWarehouses,
    warehouseIds: user.warehouseAccess.map((a) => a.warehouseId),
    ...override,
  };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected DomainError ${code}`).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
}

/** A released PO for DIL with the given lines. */
async function newPo(lines: { code: string; qty: number }[]) {
  const po = await createPurchaseOrder(manager, {
    supplierId,
    warehouseId: dil.id,
    expectedDate: null,
    notes: null,
    release: true,
    lines: lines.map((l) => ({ skuId: sku[l.code]!.id, qty: l.qty, unitCost: "2.5000" })),
  });
  return po;
}

const batch = (suffix: string, days = 200) => ({
  batchNo: `IT-${suffix}-${Date.now()}`,
  expiryDate: dateOnlyFromToday(days),
  manufactureDate: null,
  supplierLot: null,
});

/** Σ ledger per balance key must equal the balance — checked for the SKUs a test touched. */
async function expectLedgerMatchesBalances(skuIds: string[]) {
  const rows = await db.$queryRaw<{ bin: string; sku: string; status: string; balance: string; ledger: string }[]>`
    WITH l AS (
      SELECT "binId", "skuId", "batchId", "stockStatus" AS status, SUM("qtyChange") AS qty
        FROM stock_ledger WHERE "skuId" = ANY(${skuIds}::uuid[]) AND "binId" IS NOT NULL GROUP BY 1,2,3,4)
    SELECT COALESCE(b."binId", l."binId")::text AS bin, COALESCE(b."skuId", l."skuId")::text AS sku,
           COALESCE(b.status, l.status)::text AS status,
           COALESCE(b."qtyOnHand", 0)::text AS balance, COALESCE(l.qty, 0)::text AS ledger
      FROM stock_balances b
      FULL JOIN l ON l."binId" = b."binId" AND l."skuId" = b."skuId" AND l."batchId" = b."batchId" AND l.status = b.status
     WHERE COALESCE(b."skuId", l."skuId") = ANY(${skuIds}::uuid[]) AND COALESCE(b."qtyOnHand", 0) <> COALESCE(l.qty, 0)`;
  expect(rows).toEqual([]);
}

beforeAll(async () => {
  [operator, controller, manager] = await Promise.all([
    actorFor("operator1@wms.local"),
    actorFor("controller@wms.local"),
    actorFor("manager@wms.local"),
  ]);
  outsider = { ...operator, warehouseIds: [], allWarehouses: false };

  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  supplierId = (await db.supplier.findUniqueOrThrow({ where: { code: "SUP-STPL" } })).id;
  for (const code of ["BEV-WTR-600", "GRO-RIC-25", "ELE-CHG-C20", "FRO-CHK-1K"]) {
    sku[code] = await db.sku.findUniqueOrThrow({ where: { code }, select: { id: true, code: true } });
  }
  waterCaseBarcode = (await db.skuBarcode.findFirstOrThrow({ where: { skuId: sku["BEV-WTR-600"]!.id, packQty: 24 } })).barcode;
  waterUnitBarcode = (await db.skuBarcode.findFirstOrThrow({ where: { skuId: sku["BEV-WTR-600"]!.id, packQty: 1 } })).barcode;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("purchase orders", () => {
  it("creates a draft, releases it, and refuses invalid input", async () => {
    const draft = await createPurchaseOrder(manager, {
      supplierId, warehouseId: dil.id, expectedDate: null, notes: "draft", release: false,
      lines: [{ skuId: sku["GRO-RIC-25"]!.id, qty: 10, unitCost: "17.5000" }],
    });
    expect(draft.poNumber).toMatch(/^PO-DIL-\d{4}-\d{5}$/);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");

    await releasePurchaseOrder(manager, draft.id);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("EXPECTED");
    await rejects(releasePurchaseOrder(manager, draft.id), "invalidState"); // already released

    await cancelPurchaseOrder(manager, draft.id);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("CANCELLED");

    await rejects(createPurchaseOrder(manager, { supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false, lines: [] }), "poNeedsLines");
    await rejects(
      createPurchaseOrder(manager, {
        supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false,
        lines: [
          { skuId: sku["GRO-RIC-25"]!.id, qty: 1, unitCost: "1" },
          { skuId: sku["GRO-RIC-25"]!.id, qty: 2, unitCost: "1" },
        ],
      }),
      "poDuplicateSku",
    );
  });

  it("enforces permission and warehouse access in the domain layer, not only the UI", async () => {
    const lines = [{ skuId: sku["GRO-RIC-25"]!.id, qty: 1, unitCost: "1" }];
    await rejects(createPurchaseOrder(operator, { supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false, lines }), "forbidden");
    await rejects(createPurchaseOrder({ ...manager, allWarehouses: false, warehouseIds: [] }, { supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false, lines }), "forbidden");
  });
});

describe("receive → QC → putaway", () => {
  let poId: string;
  let grnId: string;
  let waterBatchNo = "";
  const touched: string[] = [];

  it("only the assigned warehouse's staff may start a receipt", async () => {
    ({ id: poId } = await newPo([
      { code: "BEV-WTR-600", qty: 100 },
      { code: "GRO-RIC-25", qty: 40 },
      { code: "ELE-CHG-C20", qty: 3 },
    ]));
    touched.push(sku["BEV-WTR-600"]!.id, sku["GRO-RIC-25"]!.id, sku["ELE-CHG-C20"]!.id);
    await rejects(startGoodsReceipt(outsider, poId), "forbidden");

    const first = await startGoodsReceipt(operator, poId);
    expect(first.created).toBe(true);
    grnId = first.id;

    const again = await startGoodsReceipt(operator, poId);
    expect(again).toEqual({ id: grnId, created: false }); // one open receipt per PO
  });

  it("reads barcodes, case packs, batches and serials; blocks over-receipt", async () => {
    expect(await scanReceive(operator, { grnId, code: "does-not-exist" })).toEqual({ status: "unknown_code" });
    expect(await scanReceive(operator, { grnId, code: sku["FRO-CHK-1K"]!.code })).toMatchObject({ status: "not_on_po" });

    // Batch-tracked: the first scan asks for a batch.
    expect(await scanReceive(operator, { grnId, code: waterUnitBarcode })).toMatchObject({ status: "needs_batch" });
    const b = batch("W");
    waterBatchNo = b.batchNo;
    expect(await scanReceive(operator, { grnId, code: waterUnitBarcode, batch: b })).toMatchObject({ status: "ok", added: 1, lineQty: 1 });

    // A case barcode counts 24 units per scan; multiplier = how many cases.
    expect(await scanReceive(operator, { grnId, code: waterCaseBarcode, batch: b })).toMatchObject({ status: "ok", added: 24, lineQty: 25 });
    expect(await scanReceive(operator, { grnId, code: waterCaseBarcode, batch: b, multiplier: 3 })).toMatchObject({ status: "ok", added: 72, lineQty: 97 });

    // 100 ordered + 5% tolerance = 105: one more case (24) would exceed it.
    expect(await scanReceive(operator, { grnId, code: waterCaseBarcode, batch: b })).toMatchObject({ status: "over_receipt", max: 8 });
    expect(await scanReceive(operator, { grnId, code: waterUnitBarcode, batch: b, multiplier: 3 })).toMatchObject({ status: "ok", lineQty: 100 });

    // Same SKU + a conflicting expiry for an existing batch is refused.
    await rejects(scanReceive(operator, { grnId, code: waterUnitBarcode, batch: { ...b, expiryDate: dateOnlyFromToday(10) } }), "batchExpiryMismatch");
    await rejects(scanReceive(operator, { grnId, code: waterUnitBarcode, batch: { ...batch("X"), expiryDate: dateOnlyFromToday(-1) } }), "expiryInPast");
    await rejects(scanReceive(operator, { grnId, code: waterUnitBarcode, batch: { ...batch("Y"), expiryDate: null } }), "expiryRequired");

    // Untracked SKU by typed code (case-insensitive), in one go.
    expect(await scanReceive(operator, { grnId, code: "gro-ric-25", multiplier: 40 })).toMatchObject({ status: "ok", lineQty: 40 });

    // Serial-tracked: needs a serial for each unit; duplicates are refused.
    expect(await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code })).toMatchObject({ status: "needs_serial" });
    const serialTag = `IT${Date.now()}`;
    expect(await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `${serialTag}-A` })).toMatchObject({ status: "ok", lineQty: 1 });
    await rejects(scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `${serialTag}-A` }), "serialDuplicate");
    expect(await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `${serialTag}-B` })).toMatchObject({ lineQty: 2 });
    expect(await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `${serialTag}-C` })).toMatchObject({ lineQty: 3 });

    // Removing a serial and counting it again.
    const serial = await db.serialNumber.findFirstOrThrow({ where: { serialNo: `${serialTag}-C` } });
    await removeReceiptSerial(operator, grnId, serial.id);
    expect(await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `${serialTag}-C` })).toMatchObject({ lineQty: 3 });

    // Manual correction of a plain line.
    const riceLine = await db.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptId: grnId, skuId: sku["GRO-RIC-25"]!.id } });
    await rejects(setReceiptLineQty(operator, grnId, riceLine.id, 999), "overReceipt");
    await setReceiptLineQty(operator, grnId, riceLine.id, 38);
    await setReceiptLineQty(operator, grnId, riceLine.id, 40);

    // Nothing has touched stock yet: counting is a draft.
    const during = await db.stockBalance.count({ where: { skuId: { in: [sku["BEV-WTR-600"]!.id, sku["GRO-RIC-25"]!.id, sku["ELE-CHG-C20"]!.id] }, status: "PENDING_QC", qtyOnHand: { gt: 0 }, bin: { warehouseId: dil.id, zone: { type: "RECEIVING" } } } });
    expect(during).toBe(0);
  });

  it("posts the receipt atomically: stock, valuation, GRNI journal, PO status, outbox", async () => {
    const before = await db.inventoryValuation.findMany({ where: { warehouseId: dil.id, skuId: { in: touched } } });
    const result = await completeReceiving(operator, grnId);
    expect(result).toMatchObject({ lines: 3, units: 143 });

    const grn = await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } });
    expect(grn.status).toBe("QC_PENDING");

    // Everything is PENDING_QC in the receiving bin.
    const pending = await db.stockBalance.findMany({ where: { skuId: { in: touched }, status: "PENDING_QC", binId: grn.receivingBinId! } });
    expect(pending.reduce((sum, p) => sum + p.qtyOnHand.toNumber(), 0)).toBeGreaterThanOrEqual(143);

    // PO fully received.
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe("RECEIVED");

    // Valuation grew by 143 units.
    const after = await db.inventoryValuation.findMany({ where: { warehouseId: dil.id, skuId: { in: touched } } });
    const sum = (rows: typeof after) => rows.reduce((s, r) => s + r.qtyOnHand.toNumber(), 0);
    expect(sum(after) - sum(before)).toBe(143);

    // GRNI journal: balanced, pending, linked to an outbox event.
    const journal = await db.journalEntry.findFirstOrThrow({ where: { referenceId: grnId, type: "GRNI" }, include: { lines: true } });
    const debit = journal.lines.reduce((s, l) => s + l.debit.toNumber(), 0);
    const credit = journal.lines.reduce((s, l) => s + l.credit.toNumber(), 0);
    expect(debit).toBeCloseTo(credit, 2);
    expect(debit).toBeCloseTo(143 * 2.5, 2);
    expect(journal.status).toBe("PENDING");
    expect(journal.outboxEventId).not.toBeNull();

    const events = await db.outboxEvent.findMany({ where: { aggregateId: grnId } });
    expect(events.map((e) => e.eventType)).toEqual(["grn.created"]);
    expect(events[0]!.status).toBe("PENDING");

    await rejects(completeReceiving(operator, grnId), "grnNotDraft"); // cannot post twice
    await rejects(scanReceive(operator, { grnId, code: waterUnitBarcode, batch: batch("Z") }), "grnNotDraft");
    await expectLedgerMatchesBalances(touched);
  });

  it("QC: only controllers/managers, every unit accounted for, then putaway tasks with suggestions", async () => {
    const lines = await db.goodsReceiptLine.findMany({ where: { goodsReceiptId: grnId }, include: { sku: true } });
    const water = lines.find((l) => l.sku.code === "BEV-WTR-600")!;
    const rice = lines.find((l) => l.sku.code === "GRO-RIC-25")!;
    const charger = lines.find((l) => l.sku.code === "ELE-CHG-C20")!;

    const verdict = [
      { lineId: water.id, damaged: 6, quarantined: 4 },
      { lineId: rice.id, damaged: 0, quarantined: 0 },
      { lineId: charger.id, damaged: 0, quarantined: 1 },
    ];
    await rejects(recordQc(operator, grnId, verdict), "forbidden");
    await rejects(recordQc(controller, grnId, verdict.slice(0, 2)), "qcIncomplete");
    await rejects(recordQc(controller, grnId, [{ ...verdict[0]!, damaged: 97 }, verdict[1]!, verdict[2]!]), "qcTotalsMismatch") // 97 + 4 > 100 received;
    await rejects(recordQc(controller, grnId, [{ ...verdict[0]!, damaged: -1 }, verdict[1]!, verdict[2]!]), "invalidQuantity");

    // water: passed + damaged + quarantined = 3 tasks, rice: 1, charger: passed + quarantined = 2.
    expect(await recordQc(controller, grnId, verdict)).toEqual({ tasks: 6, unplaced: 0 });
    await rejects(recordQc(controller, grnId, verdict), "qcWrongStatus"); // cannot be recorded twice

    expect((await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).status).toBe("PUTAWAY_PENDING");
    const qcLines = await db.goodsReceiptLine.findMany({ where: { goodsReceiptId: grnId }, include: { sku: true } });
    expect(Object.fromEntries(qcLines.map((l) => [l.sku.code, l.qcStatus]))).toEqual({
      "BEV-WTR-600": "QC_MIXED", "GRO-RIC-25": "QC_PASSED", "ELE-CHG-C20": "QC_MIXED",
    });

    // Suggestions follow the rules: damaged → damaged zone, quarantined → quarantine zone,
    // water → its configured pick face, rice (a pallet) → a pallet-size bin.
    const tasks = await db.putawayTask.findMany({
      where: { goodsReceiptLine: { goodsReceiptId: grnId } },
      include: { sku: true, suggestedBin: { include: { zone: true } } },
    });
    const pick = (code: string, status: string) => tasks.find((t) => t.sku.code === code && t.stockStatus === status)!;
    expect(pick("BEV-WTR-600", "DAMAGED").suggestedBin?.zone.type).toBe("DAMAGED");
    expect(pick("BEV-WTR-600", "QUARANTINE").suggestedBin?.zone.type).toBe("QUARANTINE");
    expect(pick("BEV-WTR-600", "AVAILABLE").suggestedBin?.code).toBe("A-01-1");
    // The stored reason is a translatable code, plus the name of the rule that picked the zone.
    expect(decodeReason(pick("BEV-WTR-600", "AVAILABLE").suggestionReason)).toEqual({ code: "pick_face", ruleName: "Small ambient items → ambient pick faces" });
    expect(decodeReason(pick("BEV-WTR-600", "DAMAGED").suggestionReason)?.code).toBe("damaged_zone");
    expect(pick("GRO-RIC-25", "AVAILABLE").suggestedBin?.sizeClass).toBe("PALLET");

    const events = await db.outboxEvent.findMany({ where: { aggregateId: grnId }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.eventType)).toEqual(["grn.created", "grn.qc_completed"]);
    await expectLedgerMatchesBalances(touched);
  });

  it("putaway: validates the destination, allows a safe override, and completes the receipt", async () => {
    const tasks = await db.putawayTask.findMany({
      where: { goodsReceiptLine: { goodsReceiptId: grnId } },
      include: { sku: true, suggestedBin: true },
      orderBy: { createdAt: "asc" },
    });
    const water = tasks.find((t) => t.sku.code === "BEV-WTR-600" && t.stockStatus === "AVAILABLE")!;
    const rice = tasks.find((t) => t.sku.code === "GRO-RIC-25")!;

    // Wrong place for good stock; unknown label; wrong item scanned; someone from another site.
    await rejects(completePutawayTask(operator, { taskId: water.id, binCode: "DMG-01", itemCode: water.sku.code }), "binWrongZone");
    await rejects(completePutawayTask(operator, { taskId: water.id, binCode: "NOPE-99", itemCode: water.sku.code }), "binNotFound");
    await rejects(completePutawayTask(operator, { taskId: water.id, binCode: "A-01-1", itemCode: sku["GRO-RIC-25"]!.code }), "itemMismatch");
    await rejects(completePutawayTask(outsider, { taskId: water.id, binCode: "A-01-1", itemCode: water.sku.code }), "forbidden");
    // A chilled-zone bin is refused for ambient goods.
    await rejects(completePutawayTask(operator, { taskId: water.id, binCode: "CH-01-2", itemCode: water.sku.code }), "binWrongTemperature");

    // Rice is a pallet SKU: a small bin is refused, another pallet bin is an accepted override.
    await rejects(completePutawayTask(operator, { taskId: rice.id, binCode: "A-01-2", itemCode: rice.sku.code }), "binTooSmall");
    const palletBins = await db.bin.findMany({ where: { warehouseId: dil.id, sizeClass: "PALLET", zone: { type: "STORAGE" } }, orderBy: { code: "asc" } });
    const alternative = palletBins.find((b) => b.id !== rice.suggestedBinId)!;
    const overridden = await completePutawayTask(operator, { taskId: rice.id, binCode: alternative.barcode ?? alternative.code, itemCode: rice.sku.code });
    expect(overridden).toMatchObject({ binCode: alternative.code, overridden: true, grnCompleted: false });

    // Finish every other task at its suggested bin, scanning item + bin.
    let last = overridden;
    for (const task of tasks.filter((t) => t.id !== rice.id)) {
      const item = await db.skuBarcode.findFirstOrThrow({ where: { skuId: task.skuId, isPrimary: true } }).catch(() => null);
      last = await completePutawayTask(operator, { taskId: task.id, binCode: task.suggestedBin!.code, itemCode: item?.barcode ?? task.sku.code });
      expect(last.overridden).toBe(false);
    }
    expect(last.grnCompleted).toBe(true);
    await rejects(completePutawayTask(operator, { taskId: water.id, binCode: "A-01-1", itemCode: water.sku.code }), "putawayNotOpen");

    const grn = await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } });
    expect(grn.status).toBe("COMPLETED");
    expect(grn.completedAt).not.toBeNull();

    // The stock now sits where the tasks sent it, with the receiving bin empty again.
    const dock = await db.stockBalance.aggregate({ where: { binId: grn.receivingBinId!, skuId: { in: touched }, status: { in: ["AVAILABLE", "DAMAGED", "QUARANTINE"] } }, _sum: { qtyOnHand: true } });
    expect(dock._sum.qtyOnHand?.toNumber() ?? 0).toBe(0);
    const waterStock = await db.stockBalance.groupBy({ by: ["status"], where: { skuId: sku["BEV-WTR-600"]!.id, bin: { zone: { type: { not: "RECEIVING" } } }, batch: { batchNo: waterBatchNo } }, _sum: { qtyOnHand: true } });
    expect(Object.fromEntries(waterStock.map((s) => [s.status, s._sum.qtyOnHand?.toNumber()]))).toEqual({ AVAILABLE: 90, DAMAGED: 6, QUARANTINE: 4 });

    // Serial numbers followed the right bucket.
    const serials = await db.serialNumber.findMany({ where: { goodsReceiptLine: { goodsReceiptId: grnId } }, include: { bin: { include: { zone: true } } }, orderBy: { serialNo: "asc" } });
    expect(serials.map((s) => s.bin?.zone.type)).toEqual(["STORAGE", "STORAGE", "QUARANTINE"]);

    // GRN completion told the ERP; journal untouched; ledger still adds up.
    const events = await db.outboxEvent.findMany({ where: { aggregateId: grnId }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.eventType)).toEqual(["grn.created", "grn.qc_completed", "grn.completed"]);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe("RECEIVED");
    await expectLedgerMatchesBalances(touched);

    // Labor was recorded for each step.
    const labor = await db.laborLog.findMany({ where: { referenceType: { in: ["GOODS_RECEIPT", "PUTAWAY_TASK"] }, activity: { in: ["RECEIVING", "QC", "PUTAWAY"] }, createdAt: { gte: grn.createdAt } } });
    expect(new Set(labor.map((l) => l.activity))).toEqual(new Set(["RECEIVING", "QC", "PUTAWAY"]));

    // Every step is in the audit trail.
    const actions = (await db.auditLog.findMany({ where: { entityId: { in: [grnId, ...tasks.map((t) => t.id)] } }, select: { action: true } })).map((a) => a.action);
    expect(new Set(actions)).toEqual(new Set(["grn.start", "grn.receive", "grn.qc", "putaway.complete"]));
  });
});

describe("partial receipts and short-closing", () => {
  it("keeps a PO partially received until the rest arrives, and lets a manager short-close it", async () => {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 100 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    await scanReceive(operator, { grnId, code: sku["GRO-RIC-25"]!.code, multiplier: 60 });
    await completeReceiving(operator, grnId);

    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe("PARTIALLY_RECEIVED");
    const line = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: poId } });
    expect(line.qtyReceived.toNumber()).toBe(60);

    await rejects(cancelPurchaseOrder(manager, poId), "poHasReceipts"); // goods already counted
    await rejects(closePurchaseOrder(manager, poId), "poHasOpenReceipts"); // QC/putaway still pending

    // A second receipt can only take the remaining 40 (+5% tolerance), not another 100.
    const second = await startGoodsReceipt(operator, poId);
    expect(second.id).not.toBe(grnId);
    expect(await scanReceive(operator, { grnId: second.id, code: sku["GRO-RIC-25"]!.code, multiplier: 100 })).toMatchObject({ status: "over_receipt", max: 42 });
    await cancelGoodsReceipt(operator, second.id);

    // Finish the first receipt's QC + putaway so the order can be short-closed.
    const l = await db.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptId: grnId } });
    await recordQc(controller, grnId, [{ lineId: l.id, damaged: 0, quarantined: 0 }]);
    // 60 sacks × 25 kg = 1 500 kg: more than one 1 000 kg pallet bin holds, so the engine splits it.
    const tasks = await db.putawayTask.findMany({ where: { goodsReceiptLineId: l.id }, include: { suggestedBin: true, sku: true }, orderBy: { createdAt: "asc" } });
    expect(tasks.map((t) => t.qty.toNumber())).toEqual([40, 20]);
    expect(new Set(tasks.map((t) => t.suggestedBinId)).size).toBe(2); // two different bins
    for (const task of tasks) await completePutawayTask(operator, { taskId: task.id, binCode: task.suggestedBin!.code, itemCode: task.sku.code });
    expect((await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).status).toBe("COMPLETED");
    await closePurchaseOrder(manager, poId);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe("CLOSED");
  });
});

describe("concurrency and cancellation", () => {
  it("parallel scans of the same item never duplicate a line or lose a count", async () => {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 50 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);

    const scans = await Promise.all(Array.from({ length: 12 }, () => scanReceive(operator, { grnId, code: sku["GRO-RIC-25"]!.code })));
    expect(scans.every((s) => s.status === "ok")).toBe(true);

    const lines = await db.goodsReceiptLine.findMany({ where: { goodsReceiptId: grnId } });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.qtyReceived.toNumber()).toBe(12);
    await cancelGoodsReceipt(operator, grnId);
  });

  it("cancelling a draft receipt removes its lines, serials and the batches it created", async () => {
    const { id: poId } = await newPo([{ code: "BEV-WTR-600", qty: 20 }, { code: "ELE-CHG-C20", qty: 2 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    const b = batch("CANCEL");
    await scanReceive(operator, { grnId, code: waterUnitBarcode, batch: b, multiplier: 5 });
    await scanReceive(operator, { grnId, code: sku["ELE-CHG-C20"]!.code, serialNo: `CX${Date.now()}` });

    await cancelGoodsReceipt(operator, grnId);
    expect((await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).status).toBe("CANCELLED");
    expect(await db.goodsReceiptLine.count({ where: { goodsReceiptId: grnId } })).toBe(0);
    expect(await db.batch.count({ where: { batchNo: b.batchNo } })).toBe(0);
    expect(await db.serialNumber.count({ where: { goodsReceiptLine: { goodsReceiptId: grnId } } })).toBe(0);
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe("EXPECTED");
    await rejects(completeReceiving(operator, grnId), "grnNotDraft");
  });

  it("an empty receipt cannot be posted", async () => {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 5 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    await rejects(completeReceiving(operator, grnId), "nothingToReceive");
    await cancelGoodsReceipt(operator, grnId);
  });
});

describe("database guarantees under the services", () => {
  it("never lets stock go negative: an over-withdrawal fails and changes nothing", async () => {
    const bin = await db.bin.findFirstOrThrow({ where: { warehouseId: dil.id, code: "STG-02" } });
    const batchRow = await db.batch.findFirstOrThrow({ where: { skuId: sku["GRO-RIC-25"]!.id, isDefault: true } });
    const attempt = db.$transaction((tx) =>
      postMovement(tx, {
        warehouseId: dil.id, binId: bin.id, skuId: sku["GRO-RIC-25"]!.id, batchId: batchRow.id, status: "AVAILABLE",
        qty: -1, type: "ADJUSTMENT_OUT", referenceType: "MANUAL",
      }),
    );
    await expect(attempt).rejects.toBeInstanceOf(InsufficientStockError);
    // ...and it is a DomainError carrying a translatable code, so a screen shows a message instead of crashing.
    await expect(attempt).rejects.toMatchObject({ code: "insufficientStock" });
    expect(await db.stockBalance.count({ where: { binId: bin.id, skuId: sku["GRO-RIC-25"]!.id } })).toBe(0);
  });

  it("refuses a putaway task of zero units", async () => {
    expect(await db.putawayTask.count()).toBeGreaterThan(0); // earlier tests created some
    await expect(db.$executeRaw`UPDATE putaway_tasks SET qty = 0 WHERE id = (SELECT id FROM putaway_tasks LIMIT 1)`).rejects.toThrow(/putaway_tasks_qty_positive/);
  });
  it("refuses to rewrite history: the ledger is append-only", async () => {
    // Row-level triggers only fire when a row matches, so make sure there is something to tamper with.
    expect(await db.stockLedger.count()).toBeGreaterThan(0);
    await expect(db.$executeRaw`UPDATE stock_ledger SET note = 'tampered' WHERE seq = (SELECT MIN(seq) FROM stock_ledger)`).rejects.toThrow(/append-only/);
    await expect(db.$executeRaw`DELETE FROM stock_ledger WHERE seq = (SELECT MIN(seq) FROM stock_ledger)`).rejects.toThrow(/append-only/);
  });
});

describe("review fixes: concurrency", () => {
  /** Receive 60 sacks (the engine splits them 40 + 20), pass them all in QC, and return the putaway tasks. */
  async function readyToPutAway() {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 60 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    await scanReceive(operator, { grnId, code: sku["GRO-RIC-25"]!.code, multiplier: 60 });
    await completeReceiving(operator, grnId);
    const line = await db.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptId: grnId } });
    await recordQc(controller, grnId, [{ lineId: line.id, damaged: 0, quarantined: 0 }]);
    const tasks = await db.putawayTask.findMany({
      where: { goodsReceiptLineId: line.id },
      include: { suggestedBin: true, sku: true },
      orderBy: { createdAt: "asc" },
    });
    // Earlier tests (and other suites sharing the database) already filled some pallet bins, so the exact split varies
    // from run to run; what matters is that the 60 are spread over at least two tasks and nothing is lost.
    const quantities = tasks.map((t) => t.qty.toNumber());
    expect(quantities.length).toBeGreaterThanOrEqual(2);
    expect(quantities.reduce((a, b) => a + b, 0)).toBe(60);
    return { poId, grnId, line, tasks };
  }

  const finish = (task: { id: string; suggestedBin: { code: string } | null; sku: { code: string } }) =>
    completePutawayTask(operator, { taskId: task.id, binCode: task.suggestedBin!.code, itemCode: task.sku.code });

  it("a double submit of one putaway task moves its stock once and leaves the sibling task intact", async () => {
    const { grnId, line, tasks } = await readyToPutAway();
    const [first, second] = tasks as [(typeof tasks)[number], (typeof tasks)[number]];

    const results = await Promise.allSettled([finish(second), finish(second)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failure = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((failure.reason as DomainError).code).toBe("putawayNotOpen");

    // The dock still holds exactly the first task's quantity, so the sibling can still be completed.
    const dock = (await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).receivingBinId!;
    const held = await db.stockBalance.aggregate({ where: { binId: dock, skuId: line.skuId, status: "AVAILABLE" }, _sum: { qtyOnHand: true } });
    expect(held._sum.qtyOnHand?.toNumber()).toBe(first.qty.toNumber());

    expect((await finish(first)).grnCompleted).toBe(true);
    await expectLedgerMatchesBalances([line.skuId]);
  });

  it("two tasks of one receipt finishing together still complete the receipt exactly once", async () => {
    const { grnId, line, tasks } = await readyToPutAway();

    await Promise.all(tasks.map(finish));

    expect((await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).status).toBe("COMPLETED");
    expect(await db.outboxEvent.count({ where: { aggregateId: grnId, eventType: "grn.completed" } })).toBe(1);
    await expectLedgerMatchesBalances([line.skuId]);
  });

  it("refuses a putaway that skips the item scan, even when called without the screen", async () => {
    const { tasks } = await readyToPutAway();
    await rejects(completePutawayTask(operator, { taskId: tasks[0]!.id, binCode: tasks[0]!.suggestedBin!.code }), "itemMismatch");
    for (const task of tasks) await finish(task);
  });

  it("cancelling a PO and opening a receipt for it at the same moment never leaves a receipt on a dead order", async () => {
    for (let round = 0; round < 8; round++) {
      const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 5 }]);
      await Promise.allSettled([cancelPurchaseOrder(manager, poId), startGoodsReceipt(operator, poId)]);

      const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });
      const open = await db.goodsReceipt.count({ where: { purchaseOrderId: poId, status: "RECEIVING" } });
      expect(po.status === "CANCELLED" && open > 0, `round ${round}: PO ${po.status} with ${open} open receipt(s)`).toBe(false);
      for (const grn of await db.goodsReceipt.findMany({ where: { purchaseOrderId: poId, status: "RECEIVING" } })) {
        await cancelGoodsReceipt(operator, grn.id);
      }
    }
  });

  it("will not post a receipt whose order was closed in the meantime", async () => {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 10 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    await scanReceive(operator, { grnId, code: sku["GRO-RIC-25"]!.code, multiplier: 4 });
    // Simulate the order disappearing under an open receipt (e.g. an ERP-driven cancellation).
    await db.purchaseOrder.update({ where: { id: poId }, data: { status: "CANCELLED" } });
    await rejects(completeReceiving(operator, grnId), "poNotReceivable");
    await db.purchaseOrder.update({ where: { id: poId }, data: { status: "EXPECTED" } });
    await cancelGoodsReceipt(operator, grnId);
  });
});

describe("review fixes: input and valuation", () => {
  it("refuses quantities the database cannot store, with readable errors", async () => {
    const { id: poId } = await newPo([{ code: "GRO-RIC-25", qty: 10 }]);
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    const code = sku["GRO-RIC-25"]!.code;
    for (const bad of [0.0001, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) {
      await rejects(scanReceive(operator, { grnId, code, multiplier: bad }), "invalidQuantity");
    }
    await scanReceive(operator, { grnId, code, multiplier: 2 });
    const line = await db.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptId: grnId } });
    await rejects(setReceiptLineQty(operator, grnId, line.id, 0.0004), "invalidQuantity");
    await cancelGoodsReceipt(operator, grnId);

    await rejects(
      createPurchaseOrder(manager, { supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false, lines: [{ skuId: sku["GRO-RIC-25"]!.id, qty: 0.0001, unitCost: "1" }] }),
      "poLineInvalid",
    );
    await rejects(
      createPurchaseOrder(manager, { supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: false, lines: [{ skuId: sku["GRO-RIC-25"]!.id, qty: 1, unitCost: "-3" }] }),
      "poLineInvalid",
    );
  });

  it("books exactly what the valuation holds: the valuation total moves by the GRNI journal amount", async () => {
    const code = "FRO-CHK-1K";
    const before = await db.inventoryValuation.findUnique({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: sku[code]!.id } } });
    const { id: poId } = await createPurchaseOrder(manager, {
      supplierId, warehouseId: dil.id, expectedDate: null, notes: null, release: true,
      // 1 001 × 0.3333 = 333.6333: a cost that does not divide into whole cents.
      lines: [{ skuId: sku[code]!.id, qty: 1001, unitCost: "0.3333" }],
    });
    const { id: grnId } = await startGoodsReceipt(operator, poId);
    await scanReceive(operator, { grnId, code, multiplier: 1001, batch: batch("VAL") });
    await completeReceiving(operator, grnId);

    const after = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: dil.id, skuId: sku[code]!.id } } });
    const journal = await db.journalEntry.findFirstOrThrow({ where: { referenceId: grnId, type: "GRNI" }, include: { lines: true } });
    const booked = journal.lines.reduce((sum, l) => sum + l.debit.toNumber(), 0);

    expect(booked).toBeCloseTo(333.63, 2);
    expect(after.totalValue.sub(before?.totalValue ?? 0).toNumber()).toBeCloseTo(booked, 2);
    await passInQc(grnId);
  });

  /** Move a posted receipt on to putaway (everything passes), so it does not linger at QC. */
  async function passInQc(grnId: string) {
    const line = await db.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptId: grnId } });
    await recordQc(controller, grnId, [{ lineId: line.id, damaged: 0, quarantined: 0 }]);
  }
});