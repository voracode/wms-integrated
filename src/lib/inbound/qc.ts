import { randomUUID } from "node:crypto";

import type { QcStatus, StockStatus } from "@/generated/prisma/client";

import { getDb } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { postMovement } from "../inventory/posting";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { encodeReason, planPutaway } from "./putaway-engine";
import { loadPutawayContext } from "./putaway";

/**
 * What the inspector found wrong with one receipt line. What PASSED is not an input: it is whatever remains of
 * the received quantity, computed here with exact decimal arithmetic. (Sending it from the browser meant
 * 0.3 − 0.1 arrived as 0.19999999999999998 and the totals check rejected a correct inspection.)
 */
export interface QcLineResult {
  lineId: string;
  damaged: number;
  quarantined: number;
  notes?: string | null;
}

/** Verdict stored on the receipt line, derived from the split. */
export function qcStatusOf(received: number, passed: number, damaged: number, quarantined: number): QcStatus {
  if (passed === received) return "QC_PASSED";
  if (passed === 0 && quarantined === 0 && damaged > 0) return "QC_DAMAGED";
  if (passed === 0 && damaged === 0 && quarantined > 0) return "QC_QUARANTINE";
  return "QC_MIXED";
}

/**
 * Quality control. Every received line must be accounted for: passed + damaged +
 * quarantined = received. Stock moves from PENDING_QC to its verdict status (in
 * the receiving bin), and one putaway task per verdict is created with the
 * engine's recommended destination.
 */
export async function recordQc(actor: Actor, grnId: string, results: QcLineResult[]): Promise<{ tasks: number; unplaced: number }> {
  requireCan(actor, "inbound.qc");

  return getDb().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM goods_receipts WHERE id = ${grnId}::uuid FOR UPDATE`;
    const grn = await tx.goodsReceipt.findUnique({ where: { id: grnId }, include: { warehouse: { select: { code: true } } } });
    if (!grn) throw new DomainError("notFound");
    requireWarehouse(actor, grn.warehouseId);
    if (grn.status !== "QC_PENDING") throw new DomainError("qcWrongStatus");
    if (!grn.receivingBinId) throw new DomainError("invalidState");

    const lines = await tx.goodsReceiptLine.findMany({
      where: { goodsReceiptId: grnId },
      orderBy: { lineNo: "asc" },
      include: { sku: true, serialNumbers: { orderBy: { serialNo: "asc" } } },
    });
    if (results.length !== lines.length || new Set(results.map((r) => r.lineId)).size !== lines.length) {
      throw new DomainError("qcIncomplete");
    }

    const context = await loadPutawayContext(tx, grn.warehouseId, lines.map((l) => l.skuId));
    const now = new Date();
    const dock = grn.receivingBinId;
    let tasks = 0;
    let unplaced = 0;
    let passedUnits = 0;

    // Post in a fixed global order (by SKU) so two receipts that share SKUs cannot lock balances in opposite orders.
    const postingOrder = [...lines].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.lineNo - b.lineNo);

    for (const line of postingOrder) {
      const result = results.find((r) => r.lineId === line.id);
      if (!result) throw new DomainError("qcIncomplete");
      const received = line.qtyReceived.toNumber();
      const { damaged, quarantined } = result;
      if (!isValidQuantity(damaged, true) || !isValidQuantity(quarantined, true)) throw new DomainError("invalidQuantity");
      const isSerial = line.sku.trackingType === "SERIAL";
      if (isSerial && (!Number.isInteger(damaged) || !Number.isInteger(quarantined))) throw new DomainError("invalidQuantity");

      const passedExact = line.qtyReceived.sub(damaged).sub(quarantined);
      if (passedExact.isNegative()) throw new DomainError("qcTotalsMismatch", { sku: line.sku.code, received });
      const passed = passedExact.toNumber();

      const buckets: { status: StockStatus & ("AVAILABLE" | "DAMAGED" | "QUARANTINE"); qty: number }[] = (
        [
          { status: "AVAILABLE", qty: passed },
          { status: "DAMAGED", qty: damaged },
          { status: "QUARANTINE", qty: quarantined },
        ] as const
      ).filter((b) => b.qty > 0);

      const base = {
        warehouseId: grn.warehouseId,
        binId: dock,
        skuId: line.skuId,
        batchId: line.batchId,
        type: "STATUS_CHANGE" as const,
        referenceType: "GOODS_RECEIPT" as const,
        referenceId: grn.id,
        referenceNo: grn.grnNumber,
        performedById: actor.id,
        occurredAt: now,
      };

      // Release PENDING_QC into the verdict buckets. Serial units are assigned in serial-number order.
      if (isSerial) {
        const order = buckets.flatMap((b) => Array.from({ length: b.qty }, () => b.status));
        for (const [i, serial] of line.serialNumbers.entries()) {
          const status = order[i];
          if (!status) throw new DomainError("serialCountMismatch", { sku: line.sku.code });
          const correlationId = randomUUID();
          await postMovement(tx, { ...base, status: "PENDING_QC", qty: -1, serialNumberId: serial.id, correlationId });
          await postMovement(tx, { ...base, status, qty: 1, serialNumberId: serial.id, correlationId });
          await tx.serialNumber.update({ where: { id: serial.id }, data: { status: status === "AVAILABLE" ? "IN_STOCK" : "QUARANTINE" } });
        }
      } else {
        const correlationId = randomUUID();
        await postMovement(tx, { ...base, status: "PENDING_QC", qty: line.qtyReceived.neg(), correlationId });
        for (const bucket of buckets) await postMovement(tx, { ...base, status: bucket.status, qty: bucket.qty, correlationId });
      }

      for (const bucket of buckets) {
        // A quantity too big for any one bin is split into several tasks.
        for (const placement of planPutaway(context, line.skuId, bucket.qty, bucket.status)) {
          if (!placement.recommendation.binId) unplaced++;
          await tx.putawayTask.create({
            data: {
              warehouseId: grn.warehouseId,
              goodsReceiptLineId: line.id,
              skuId: line.skuId,
              batchId: line.batchId,
              qty: placement.qty,
              stockStatus: bucket.status,
              fromBinId: dock,
              suggestedBinId: placement.recommendation.binId,
              suggestionReason: encodeReason(placement.recommendation),
            },
          });
          tasks++;
        }
      }

      passedUnits += passed;
      await tx.goodsReceiptLine.update({
        where: { id: line.id },
        data: {
          qtyPassed: passed,
          qtyDamaged: damaged,
          qtyQuarantined: quarantined,
          qcStatus: qcStatusOf(received, passed, damaged, quarantined),
          qcNotes: result.notes?.trim() || null,
          qcById: actor.id,
          qcAt: now,
        },
      });
    }

    const flipped = await tx.goodsReceipt.updateMany({ where: { id: grnId, status: "QC_PENDING" }, data: { status: "PUTAWAY_PENDING" } });
    if (flipped.count === 0) throw new DomainError("qcWrongStatus");

    await enqueueEvent(tx, {
      aggregateType: "GoodsReceipt",
      aggregateId: grn.id,
      eventType: "grn.qc_completed",
      dedupeKey: `grn.qc_completed:${grn.id}`,
      warehouseId: grn.warehouseId,
      correlationId: grn.grnNumber,
      payload: {
        grnNumber: grn.grnNumber,
        lines: lines.map((l) => {
          const r = results.find((x) => x.lineId === l.id);
          const damaged = r?.damaged ?? 0;
          const quarantined = r?.quarantined ?? 0;
          return {
            sku: l.sku.code,
            received: l.qtyReceived.toString(),
            passed: l.qtyReceived.sub(damaged).sub(quarantined).toString(),
            damaged,
            quarantined,
          };
        }),
      },
    });

    await tx.laborLog.create({
      data: { userId: actor.id, warehouseId: grn.warehouseId, activity: "QC", referenceType: "GOODS_RECEIPT", referenceId: grn.id, startedAt: grn.receivedAt, endedAt: now, durationSeconds: Math.max(0, Math.round((now.getTime() - grn.receivedAt.getTime()) / 1000)), units: lines.length },
    });

    await auditAs(tx, actor, {
      action: "grn.qc",
      entityType: "GoodsReceipt",
      entityId: grn.id,
      warehouseId: grn.warehouseId,
      after: { grnNumber: grn.grnNumber, passedUnits, tasks, unplaced },
    });

    return { tasks, unplaced };
  });
}
