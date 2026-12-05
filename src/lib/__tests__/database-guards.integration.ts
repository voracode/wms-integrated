/**
 * The database's own guarantees for accounting records and receipts, tried against a real PostgreSQL:
 * these must hold even when application code is wrong or bypassed.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createJournalEntry } from "../accounting";
import { getDb } from "../db";
import type { Actor } from "../domain";
import { createPurchaseOrder } from "../inbound/purchase-orders";
import { startGoodsReceipt } from "../inbound/receiving";

const db = getDb();
let warehouse: { id: string; code: string };

const INVENTORY = { code: "1300", name: "Inventory" };
const GRNI = { code: "2105", name: "Goods Received Not Invoiced" };

function newJournal(referenceId: string = randomUUID()) {
  return db.$transaction((tx) =>
    createJournalEntry(tx, {
      type: "GRNI",
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      referenceType: "MANUAL",
      referenceId,
      referenceNo: "GUARD-TEST",
      description: "guard test",
      lines: [
        { account: INVENTORY, debit: "10.00" },
        { account: GRNI, credit: "10.00" },
      ],
    }),
  );
}

beforeAll(async () => {
  warehouse = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("journals", () => {
  it("cannot be left unbalanced by deleting one side of an entry", async () => {
    const { id } = await newJournal();
    await expect(
      db.$transaction((tx) => tx.$executeRaw`DELETE FROM journal_lines WHERE "journalEntryId" = ${id}::uuid AND "lineNo" = 2`),
    ).rejects.toThrow(/unbalanced/);
  });

  it("cannot be left unbalanced by moving a line to another entry", async () => {
    const [a, b] = [await newJournal(), await newJournal()];
    await expect(
      db.$transaction((tx) => tx.$executeRaw`UPDATE journal_lines SET "journalEntryId" = ${b.id}::uuid, "lineNo" = 3 WHERE "journalEntryId" = ${a.id}::uuid AND "lineNo" = 1`),
    ).rejects.toThrow(/unbalanced/);
  });

  it("must have lines", async () => {
    await expect(
      db.$transaction((tx) =>
        tx.journalEntry.create({
          data: {
            entryNumber: `JE-GUARD-${randomUUID().slice(0, 8)}`, type: "GRNI", warehouseId: warehouse.id,
            entryDate: new Date(), referenceType: "MANUAL", referenceId: randomUUID(), totalAmount: 0,
          },
        }),
      ),
    ).rejects.toThrow(/no lines/);
  });

  it("are never deleted", async () => {
    const { id } = await newJournal();
    await expect(db.journalEntry.delete({ where: { id } })).rejects.toThrow(/not allowed|append-only/);
  });

  it("are frozen once posted: amounts, lines and the entry itself", async () => {
    const { id } = await newJournal();
    await db.journalEntry.update({ where: { id }, data: { status: "POSTED", postedAt: new Date() } });

    await expect(db.journalEntry.update({ where: { id }, data: { totalAmount: 999 } })).rejects.toThrow(/posted/);
    await expect(db.journalEntry.update({ where: { id }, data: { status: "PENDING" } })).rejects.toThrow(/posted/);
    await expect(db.$executeRaw`UPDATE journal_lines SET debit = 999 WHERE "journalEntryId" = ${id}::uuid AND "lineNo" = 1`).rejects.toThrow(/posted/);
    await expect(db.$executeRaw`DELETE FROM journal_lines WHERE "journalEntryId" = ${id}::uuid`).rejects.toThrow(/posted/);
  });

  it("allow one GRNI accrual per receipt, never two", async () => {
    const receipt = randomUUID();
    await newJournal(receipt);
    await expect(newJournal(receipt)).rejects.toThrow();
  });
});

describe("goods receipts", () => {
  it("allow only one receipt in the counting stage per purchase order, even if the service lock is bypassed", async () => {
    const manager = await db.user.findUniqueOrThrow({ where: { email: "manager@wms.local" }, include: { warehouseAccess: true } });
    const actor: Actor = {
      id: manager.id, email: manager.email, role: manager.role, allWarehouses: manager.allWarehouses,
      warehouseIds: manager.warehouseAccess.map((a) => a.warehouseId),
    };
    const sku = await db.sku.findUniqueOrThrow({ where: { code: "GRO-RIC-25" }, select: { id: true } });
    const supplier = await db.supplier.findUniqueOrThrow({ where: { code: "SUP-STPL" }, select: { id: true } });
    const { id: poId } = await createPurchaseOrder(actor, {
      supplierId: supplier.id, warehouseId: warehouse.id, expectedDate: null, notes: null, release: true,
      lines: [{ skuId: sku.id, qty: 5, unitCost: "1.0000" }],
    });
    await startGoodsReceipt({ ...actor, role: "OPERATOR" }, poId).catch(() => startGoodsReceipt(actor, poId));

    await expect(
      db.goodsReceipt.create({
        data: { grnNumber: `GRN-GUARD-${randomUUID().slice(0, 8)}`, warehouseId: warehouse.id, purchaseOrderId: poId, supplierId: supplier.id, status: "RECEIVING" },
      }),
    ).rejects.toThrow();
  });
});

describe("document sanity", () => {
  it("refuses a negative unit cost and a cancelled quantity above the ordered quantity on a PO line", async () => {
    const manager = await db.user.findUniqueOrThrow({ where: { email: "manager@wms.local" }, include: { warehouseAccess: true } });
    const actor: Actor = {
      id: manager.id, email: manager.email, role: manager.role, allWarehouses: manager.allWarehouses,
      warehouseIds: manager.warehouseAccess.map((a) => a.warehouseId),
    };
    const sku = await db.sku.findUniqueOrThrow({ where: { code: "GRO-RIC-25" }, select: { id: true } });
    const supplier = await db.supplier.findUniqueOrThrow({ where: { code: "SUP-STPL" }, select: { id: true } });
    const { id: poId } = await createPurchaseOrder(actor, {
      supplierId: supplier.id, warehouseId: warehouse.id, expectedDate: null, notes: null, release: false,
      lines: [{ skuId: sku.id, qty: 5, unitCost: "1.0000" }],
    });

    await expect(db.$executeRaw`UPDATE purchase_order_lines SET "unitCost" = -1 WHERE "purchaseOrderId" = ${poId}::uuid`).rejects.toThrow(/purchase_order_lines_cost_nonneg/);
    await expect(db.$executeRaw`UPDATE purchase_order_lines SET "qtyCancelled" = 6 WHERE "purchaseOrderId" = ${poId}::uuid`).rejects.toThrow(/purchase_order_lines_cancelled_valid/);
  });
});