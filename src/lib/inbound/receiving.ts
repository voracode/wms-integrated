import { randomUUID } from "node:crypto";

import { Prisma } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts } from "../accounting";
import { todayInDili } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { postMovement } from "../inventory/posting";
import { valuationReceive } from "../inventory/valuation";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { resolveSkuCode } from "./lookup";
import { recomputePurchaseOrderStatus } from "./purchase-orders";

const DEFAULT_TOLERANCE_PERCENT = 5;

/** Prisma's unique-constraint violation (two requests created the same serial / batch at once). */
const isUniqueViolation = (error: unknown): boolean => (error as { code?: string } | null)?.code === "P2002";

/** Serialise everything that touches one receipt: concurrent scans must not create duplicate lines. */
async function lockGoodsReceipt(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM goods_receipts WHERE id = ${id}::uuid FOR UPDATE`;
  const grn = await tx.goodsReceipt.findUnique({ where: { id }, include: { warehouse: { select: { code: true } } } });
  if (!grn) throw new DomainError("notFound");
  return grn;
}

async function overReceiptTolerance(tx: Tx): Promise<number> {
  const setting = await tx.systemSetting.findUnique({ where: { key: "inbound.over_receipt_tolerance_percent" } });
  const value = Number(setting?.value);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TOLERANCE_PERCENT;
}

// ── start ────────────────────────────────────────────────────────────────────

/** Open a receipt for a PO, or return the one already being counted (one open receipt per PO). */
export async function startGoodsReceipt(actor: Actor, purchaseOrderId: string): Promise<{ id: string; created: boolean }> {
  requireCan(actor, "inbound.receive");

  return getDb().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM purchase_orders WHERE id = ${purchaseOrderId}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUnique({ where: { id: purchaseOrderId }, include: { warehouse: { select: { id: true, code: true, isActive: true } } } });
    if (!po) throw new DomainError("notFound");
    requireWarehouse(actor, po.warehouseId);
    if (po.status !== "EXPECTED" && po.status !== "PARTIALLY_RECEIVED") throw new DomainError("poNotReceivable");
    if (!po.warehouse.isActive) throw new DomainError("warehouseRequired");

    const open = await tx.goodsReceipt.findFirst({ where: { purchaseOrderId, status: "RECEIVING" }, select: { id: true } });
    if (open) return { id: open.id, created: false };

    const dock = await tx.bin.findFirst({
      where: { warehouseId: po.warehouseId, status: "ACTIVE", zone: { type: "RECEIVING", isActive: true } },
      orderBy: { code: "asc" },
      select: { id: true },
    });
    if (!dock) throw new DomainError("noReceivingBin");

    const now = new Date();
    const grn = await tx.goodsReceipt.create({
      data: {
        grnNumber: await nextNumber(tx, "GRN", po.warehouse.code, now),
        warehouseId: po.warehouseId,
        purchaseOrderId: po.id,
        supplierId: po.supplierId,
        status: "RECEIVING",
        receivingBinId: dock.id,
        receivedById: actor.id,
        receivedAt: now,
      },
      select: { id: true, grnNumber: true },
    });
    await auditAs(tx, actor, { action: "grn.start", entityType: "GoodsReceipt", entityId: grn.id, warehouseId: po.warehouseId, after: { grnNumber: grn.grnNumber, poNumber: po.poNumber } });
    return { id: grn.id, created: true };
  });
}

// ── scanning ─────────────────────────────────────────────────────────────────

export interface BatchInput {
  batchNo: string;
  expiryDate: Date | null;
  manufactureDate: Date | null;
  supplierLot: string | null;
}

export interface ScanInput {
  grnId: string;
  /** What the scanner read (barcode) or the operator typed (SKU code). */
  code: string;
  /** How many scans / packs this is (default 1). A case barcode multiplies by its pack size. */
  multiplier?: number;
  /** Required the second time round for batch-tracked SKUs. */
  batch?: BatchInput;
  /** Required for serial-tracked SKUs: one serial per scan. */
  serialNo?: string;
}

type SkuRef = { id: string; code: string; name: string; hasExpiry?: boolean };

export type ScanOutcome =
  | { status: "ok"; lineId: string; sku: SkuRef; added: number; lineQty: number }
  | { status: "needs_batch"; sku: SkuRef & { hasExpiry: boolean } }
  | { status: "needs_serial"; sku: SkuRef }
  | { status: "unknown_code" }
  | { status: "sku_inactive"; sku: SkuRef }
  | { status: "not_on_po"; sku: SkuRef }
  | { status: "over_receipt"; sku: SkuRef; max: number };

export async function scanReceive(actor: Actor, input: ScanInput): Promise<ScanOutcome> {
  requireCan(actor, "inbound.receive");

  return getDb().$transaction(async (tx) => {
    const grn = await lockGoodsReceipt(tx, input.grnId);
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "RECEIVING") throw new DomainError("grnNotDraft");
    if (!grn.purchaseOrderId) throw new DomainError("invalidState");

    const resolved = await resolveSkuCode(tx, grn.warehouseId, input.code);
    if (!resolved) return { status: "unknown_code" };
    const { sku } = resolved;
    const ref: SkuRef = { id: sku.id, code: sku.code, name: sku.name };
    if (sku.status !== "ACTIVE") return { status: "sku_inactive", sku: ref };

    const multiplier = input.multiplier ?? 1;
    const units = multiplier * resolved.packQty;
    if (!isValidQuantity(multiplier) || !isValidQuantity(units)) throw new DomainError("invalidQuantity");
    if (sku.trackingType === "SERIAL" && (units !== 1 || !Number.isInteger(units))) throw new DomainError("serialOneAtATime");

    // Which PO line does this SKU belong to, and how much more may we take?
    const poLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: grn.purchaseOrderId, skuId: sku.id }, orderBy: { lineNo: "asc" } });
    if (poLines.length === 0) return { status: "not_on_po", sku: ref };

    const tolerance = await overReceiptTolerance(tx);
    const drafts = await tx.goodsReceiptLine.groupBy({ by: ["purchaseOrderLineId"], where: { goodsReceiptId: grn.id, skuId: sku.id }, _sum: { qtyReceived: true } });
    const draftOf = (lineId: string) => drafts.find((d) => d.purchaseOrderLineId === lineId)?._sum.qtyReceived ?? new Prisma.Decimal(0);

    const capacityOf = (line: (typeof poLines)[number]) => {
      const open = line.qtyOrdered.sub(line.qtyCancelled).sub(line.qtyReceived);
      return open.mul(1 + tolerance / 100).sub(draftOf(line.id));
    };
    const poLine = poLines.find((l) => capacityOf(l).gte(units));
    if (!poLine) {
      const best = poLines.reduce((max, l) => (capacityOf(l).gt(max) ? capacityOf(l) : max), new Prisma.Decimal(0));
      return { status: "over_receipt", sku: ref, max: Math.max(0, Math.floor(best.toNumber())) };
    }

    // Batch / serial requirements.
    let batchId: string;
    if (sku.trackingType === "BATCH") {
      if (!input.batch) return { status: "needs_batch", sku: { ...ref, hasExpiry: sku.hasExpiry } };
      batchId = await resolveBatch(tx, sku, input.batch, grn.supplierId);
    } else {
      const fallback = await tx.batch.findFirst({ where: { skuId: sku.id, isDefault: true }, select: { id: true } });
      if (!fallback) throw new DomainError("invalidState");
      batchId = fallback.id;
      if (sku.trackingType === "SERIAL" && !input.serialNo?.trim()) return { status: "needs_serial", sku: ref };
    }

    // A serial must be unique before anything is written.
    const serialNo = sku.trackingType === "SERIAL" ? (input.serialNo ?? "").trim() : "";
    if (sku.trackingType === "SERIAL") {
      if (serialNo.length > 80) throw new DomainError("invalidQuantity");
      const clash = await tx.serialNumber.findUnique({ where: { skuId_serialNo: { skuId: sku.id, serialNo } }, select: { id: true } });
      if (clash) throw new DomainError("serialDuplicate", { serial: serialNo });
    }

    // Add to the receipt line for (sku, batch), creating it on first sight. The line is created WITH its
    // first quantity: the database refuses a receipt line of zero (goods_receipt_lines_qty_valid).
    // Match on the PO line too: when an ERP order carries the same SKU twice, a scan must be counted
    // against the line whose open quantity was just checked, not against whichever line came first.
    const existing = await tx.goodsReceiptLine.findFirst({
      where: { goodsReceiptId: grn.id, skuId: sku.id, batchId, purchaseOrderLineId: poLine.id },
    });
    let line;
    if (existing) {
      line = await tx.goodsReceiptLine.update({ where: { id: existing.id }, data: { qtyReceived: { increment: units } } });
    } else {
      const last = await tx.goodsReceiptLine.aggregate({ where: { goodsReceiptId: grn.id }, _max: { lineNo: true } });
      line = await tx.goodsReceiptLine.create({
        data: {
          goodsReceiptId: grn.id,
          lineNo: (last._max.lineNo ?? 0) + 1,
          purchaseOrderLineId: poLine.id,
          skuId: sku.id,
          batchId,
          qtyExpected: poLine.qtyOrdered.sub(poLine.qtyCancelled).sub(poLine.qtyReceived),
          qtyReceived: new Prisma.Decimal(units),
          unitCost: poLine.unitCost,
        },
      });
    }

    if (sku.trackingType === "SERIAL") {
      try {
        await tx.serialNumber.create({
          data: { skuId: sku.id, serialNo, batchId, status: "IN_STOCK", warehouseId: grn.warehouseId, binId: grn.receivingBinId, goodsReceiptLineId: line.id },
        });
      } catch (error) {
        // Another receipt registered the same serial between our check and this insert.
        if (isUniqueViolation(error)) throw new DomainError("serialDuplicate", { serial: serialNo });
        throw error;
      }
    }

    return { status: "ok", lineId: line.id, sku: ref, added: units, lineQty: line.qtyReceived.toNumber() };
  });
}

/** Find the batch (creating it on first sight) and make sure what was typed agrees with what is on record. */
async function resolveBatch(
  tx: Tx,
  sku: { id: string; hasExpiry: boolean },
  input: BatchInput,
  supplierId: string,
): Promise<string> {
  const batchNo = input.batchNo.trim();
  if (!batchNo || batchNo.length > 60) throw new DomainError("batchRequired");
  const today = todayInDili();

  if (sku.hasExpiry) {
    if (!input.expiryDate) throw new DomainError("expiryRequired");
    if (input.expiryDate.getTime() < today.getTime()) throw new DomainError("expiryInPast");
  }
  if (input.manufactureDate && input.expiryDate && input.manufactureDate.getTime() > input.expiryDate.getTime()) {
    throw new DomainError("expiryBeforeManufacture");
  }

  const existing = await tx.batch.findUnique({ where: { skuId_batchNo: { skuId: sku.id, batchNo } } });
  if (existing) {
    if (existing.status !== "AVAILABLE") throw new DomainError("batchBlocked");
    if (input.expiryDate && existing.expiryDate && input.expiryDate.getTime() !== existing.expiryDate.getTime()) {
      throw new DomainError("batchExpiryMismatch");
    }
    return existing.id;
  }

  try {
    const created = await tx.batch.create({
      data: {
        skuId: sku.id,
        batchNo,
        supplierId,
        supplierLotNo: input.supplierLot,
        manufactureDate: input.manufactureDate,
        expiryDate: sku.hasExpiry ? input.expiryDate : null,
      },
      select: { id: true },
    });
    return created.id;
  } catch (error) {
    // Two receipts introduced the same new batch at the same moment; the loser simply scans again.
    if (isUniqueViolation(error)) throw new DomainError("tryAgain");
    throw error;
  }
}

// ── corrections ──────────────────────────────────────────────────────────────

/** Set a non-serial line's counted quantity (0 removes the line). */
export async function setReceiptLineQty(actor: Actor, grnId: string, lineId: string, qty: number): Promise<void> {
  requireCan(actor, "inbound.receive");
  if (!isValidQuantity(qty, true)) throw new DomainError("invalidQuantity");

  await getDb().$transaction(async (tx) => {
    const grn = await lockGoodsReceipt(tx, grnId);
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "RECEIVING") throw new DomainError("grnNotDraft");

    const line = await tx.goodsReceiptLine.findFirst({ where: { id: lineId, goodsReceiptId: grnId }, include: { sku: { select: { trackingType: true } } } });
    if (!line) throw new DomainError("notFound");
    if (line.sku.trackingType === "SERIAL") throw new DomainError("serialOneAtATime");

    if (qty === 0) {
      await tx.goodsReceiptLine.delete({ where: { id: line.id } });
      await discardUnusedBatch(tx, line.batchId, grn.createdAt);
      return;
    }

    if (line.purchaseOrderLineId) {
      const poLine = await tx.purchaseOrderLine.findUniqueOrThrow({ where: { id: line.purchaseOrderLineId } });
      const tolerance = await overReceiptTolerance(tx);
      const others = await tx.goodsReceiptLine.aggregate({
        where: { goodsReceiptId: grnId, purchaseOrderLineId: poLine.id, id: { not: line.id } },
        _sum: { qtyReceived: true },
      });
      const open = poLine.qtyOrdered.sub(poLine.qtyCancelled).sub(poLine.qtyReceived);
      const max = open.mul(1 + tolerance / 100).sub(others._sum.qtyReceived ?? 0);
      if (new Prisma.Decimal(qty).gt(max)) throw new DomainError("overReceipt", { max: Math.max(0, Math.floor(max.toNumber())) });
    }
    await tx.goodsReceiptLine.update({ where: { id: line.id }, data: { qtyReceived: qty } });
  });
}

/** Remove one scanned serial from the draft; the line disappears with its last serial. */
export async function removeReceiptSerial(actor: Actor, grnId: string, serialId: string): Promise<void> {
  requireCan(actor, "inbound.receive");

  await getDb().$transaction(async (tx) => {
    const grn = await lockGoodsReceipt(tx, grnId);
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "RECEIVING") throw new DomainError("grnNotDraft");

    const serial = await tx.serialNumber.findFirst({ where: { id: serialId, goodsReceiptLine: { goodsReceiptId: grnId } } });
    if (!serial?.goodsReceiptLineId) throw new DomainError("notFound");

    await tx.serialNumber.delete({ where: { id: serial.id } });
    const line = await tx.goodsReceiptLine.update({ where: { id: serial.goodsReceiptLineId }, data: { qtyReceived: { decrement: 1 } } });
    if (line.qtyReceived.lte(0)) {
      await tx.goodsReceiptLine.delete({ where: { id: line.id } });
    }
  });
}

/** A batch minted for a receipt that is then abandoned must not linger as an orphan. */
async function discardUnusedBatch(tx: Tx, batchId: string, receiptCreatedAt: Date): Promise<void> {
  const batch = await tx.batch.findUnique({
    where: { id: batchId },
    include: { _count: { select: { stockBalances: true, ledgerEntries: true, goodsReceiptLines: true, serialNumbers: true } } },
  });
  if (!batch || batch.isDefault || batch.createdAt < receiptCreatedAt) return;
  const { stockBalances, ledgerEntries, goodsReceiptLines, serialNumbers } = batch._count;
  if (stockBalances + ledgerEntries + goodsReceiptLines + serialNumbers === 0) await tx.batch.delete({ where: { id: batchId } });
}

export async function cancelGoodsReceipt(actor: Actor, grnId: string): Promise<void> {
  requireCan(actor, "inbound.receive");

  await getDb().$transaction(async (tx) => {
    const grn = await lockGoodsReceipt(tx, grnId);
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "RECEIVING") throw new DomainError("grnNotDraft");

    const lines = await tx.goodsReceiptLine.findMany({ where: { goodsReceiptId: grnId }, select: { id: true, batchId: true } });
    await tx.serialNumber.deleteMany({ where: { goodsReceiptLineId: { in: lines.map((l) => l.id) } } });
    await tx.goodsReceiptLine.deleteMany({ where: { goodsReceiptId: grnId } });
    for (const line of lines) await discardUnusedBatch(tx, line.batchId, grn.createdAt);

    await tx.goodsReceipt.update({ where: { id: grnId }, data: { status: "CANCELLED" } });
    await auditAs(tx, actor, { action: "grn.cancel", entityType: "GoodsReceipt", entityId: grnId, warehouseId: grn.warehouseId, after: { grnNumber: grn.grnNumber } });
  });
}

// ── posting ──────────────────────────────────────────────────────────────────

/**
 * Finish counting: post every line into the receiving bin as PENDING_QC stock,
 * value it, book the GRNI accrual, update the PO and tell the ERP — all in one
 * transaction. Either the whole receipt exists or none of it does.
 */
export async function completeReceiving(actor: Actor, grnId: string): Promise<{ grnNumber: string; lines: number; units: number }> {
  requireCan(actor, "inbound.receive");

  return getDb().$transaction(async (tx) => {
    const grn = await lockGoodsReceipt(tx, grnId);
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "RECEIVING") throw new DomainError("grnNotDraft");
    if (!grn.receivingBinId || !grn.purchaseOrderId) throw new DomainError("invalidState");

    const lines = await tx.goodsReceiptLine.findMany({
      where: { goodsReceiptId: grnId },
      orderBy: { lineNo: "asc" },
      include: { sku: true, batch: true, serialNumbers: { orderBy: { serialNo: "asc" } } },
    });
    if (lines.length === 0) throw new DomainError("nothingToReceive");

    const now = new Date();
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: grn.purchaseOrderId }, select: { poNumber: true, status: true } });
    // The order may have been closed or cancelled while this receipt was being counted.
    if (po.status !== "EXPECTED" && po.status !== "PARTIALLY_RECEIVED") throw new DomainError("poNotReceivable");
    const poNumber = po.poNumber;
    let journalTotal = new Prisma.Decimal(0);
    let units = new Prisma.Decimal(0);

    // Post in a fixed global order (by SKU). Two receipts that share SKUs but were scanned in a different
    // order would otherwise lock the same valuation/balance rows in opposite orders and deadlock.
    const postingOrder = [...lines].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.lineNo - b.lineNo);

    for (const line of postingOrder) {
      if (line.sku.trackingType === "SERIAL" && line.serialNumbers.length !== line.qtyReceived.toNumber()) {
        throw new DomainError("serialCountMismatch", { sku: line.sku.code });
      }

      await valuationReceive(tx, {
        warehouseId: grn.warehouseId, skuId: line.skuId, method: line.sku.costingMethod, batchId: line.batchId,
        qty: line.qtyReceived, unitCost: line.unitCost, receivedAt: now, goodsReceiptLineId: line.id,
      });

      const base = {
        warehouseId: grn.warehouseId,
        binId: grn.receivingBinId,
        skuId: line.skuId,
        batchId: line.batchId,
        status: "PENDING_QC" as const,
        type: "RECEIPT" as const,
        referenceType: "GOODS_RECEIPT" as const,
        referenceId: grn.id,
        referenceNo: grn.grnNumber,
        performedById: actor.id,
        unitCost: line.unitCost,
        occurredAt: now,
      };
      if (line.sku.trackingType === "SERIAL") {
        for (const serial of line.serialNumbers) {
          await postMovement(tx, { ...base, qty: 1, serialNumberId: serial.id, correlationId: randomUUID() });
        }
      } else {
        await postMovement(tx, { ...base, qty: line.qtyReceived, correlationId: randomUUID() });
      }

      if (!line.purchaseOrderLineId) throw new DomainError("invalidState");
      await tx.purchaseOrderLine.update({ where: { id: line.purchaseOrderLineId }, data: { qtyReceived: { increment: line.qtyReceived } } });
      journalTotal = journalTotal.add(line.qtyReceived.mul(line.unitCost).toDecimalPlaces(2));
      units = units.add(line.qtyReceived);
    }

    const flipped = await tx.goodsReceipt.updateMany({ where: { id: grnId, status: "RECEIVING" }, data: { status: "QC_PENDING", receivedAt: now } });
    if (flipped.count === 0) throw new DomainError("grnNotDraft");
    await recomputePurchaseOrderStatus(tx, grn.purchaseOrderId);

    // GRNI: the stock is on the books before the supplier invoice arrives.
    const gl = await getGlAccounts(tx);
    const journal = await createJournalEntry(tx, {
      type: "GRNI",
      warehouseId: grn.warehouseId,
      warehouseCode: grn.warehouse.code,
      referenceType: "GOODS_RECEIPT",
      referenceId: grn.id,
      referenceNo: grn.grnNumber,
      description: `GRNI for ${grn.grnNumber} (${poNumber})`,
      at: now,
      lines: [
        { account: gl.inventory, debit: journalTotal, description: `Stock received ${grn.grnNumber}` },
        { account: gl.grni, credit: journalTotal, description: `Accrual ${poNumber}` },
      ],
    });

    await enqueueEvent(tx, {
      aggregateType: "GoodsReceipt",
      aggregateId: grn.id,
      eventType: "grn.created",
      dedupeKey: `grn.created:${grn.id}`,
      warehouseId: grn.warehouseId,
      correlationId: poNumber,
      payload: {
        grnNumber: grn.grnNumber,
        poNumber,
        warehouse: grn.warehouse.code,
        receivedAt: now.toISOString(),
        journal: journal.entryNumber,
        lines: lines.map((l) => ({
          sku: l.sku.code,
          batchNo: l.batch.isDefault ? null : l.batch.batchNo,
          expiryDate: l.batch.expiryDate ? l.batch.expiryDate.toISOString().slice(0, 10) : null,
          qtyReceived: l.qtyReceived.toString(),
          unitCost: l.unitCost.toString(),
        })),
      },
    });

    await tx.laborLog.create({
      data: {
        userId: actor.id,
        warehouseId: grn.warehouseId,
        activity: "RECEIVING",
        referenceType: "GOODS_RECEIPT",
        referenceId: grn.id,
        startedAt: grn.createdAt,
        endedAt: now,
        durationSeconds: Math.max(0, Math.round((now.getTime() - grn.createdAt.getTime()) / 1000)),
        units,
      },
    });

    await auditAs(tx, actor, {
      action: "grn.receive",
      entityType: "GoodsReceipt",
      entityId: grn.id,
      warehouseId: grn.warehouseId,
      after: { grnNumber: grn.grnNumber, lines: lines.length, units: units.toString(), journal: journal.entryNumber },
    });

    return { grnNumber: grn.grnNumber, lines: lines.length, units: units.toNumber() };
  });
}
