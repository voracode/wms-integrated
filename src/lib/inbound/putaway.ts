import type { Bin, Sku, Zone } from "@/generated/prisma/client";

import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { postMovement } from "../inventory/posting";
import { enqueueEvent } from "../outbox";
import { randomUUID } from "node:crypto";

import { resolveBin, resolveSkuCode } from "./lookup";
import { recomputePurchaseOrderStatus } from "./purchase-orders";
import { capacityLeft, sizeFits, type PutawayContext, type PutawaySku } from "./putaway-engine";

// ── engine context ───────────────────────────────────────────────────────────

/**
 * Everything the engine needs for one warehouse: bins with their live occupancy,
 * the putaway rules, and per-SKU settings. Occupancy includes stock already
 * promised to bins by other pending putaway tasks, so a burst of suggestions
 * does not send everything to the same shelf.
 */
export async function loadPutawayContext(tx: Tx, warehouseId: string, skuIds: string[]): Promise<PutawayContext> {
  // Sequential on purpose: a transaction owns one connection, which runs one query at a time.
  // Bins of a deactivated zone are not candidates for new stock.
  const bins = await tx.bin.findMany({
    where: { warehouseId, zone: { isActive: true } },
    include: { zone: { select: { type: true, temperatureClass: true } } },
  });
  const rules = await tx.putawayRule.findMany({ where: { warehouseId, isActive: true } });
  const balances = await tx.stockBalance.groupBy({ by: ["binId", "skuId"], where: { warehouseId, qtyOnHand: { gt: 0 } }, _sum: { qtyOnHand: true } });
  const pending = await tx.putawayTask.findMany({
    where: { warehouseId, status: { in: ["PENDING", "IN_PROGRESS"] }, suggestedBinId: { not: null } },
    select: { suggestedBinId: true, skuId: true, qty: true },
  });
  const settingRows = await tx.skuWarehouseSetting.findMany({
    where: { warehouseId, skuId: { in: skuIds } },
    select: { skuId: true, defaultPickBinId: true, preferredZoneId: true },
  });

  const involved = new Set<string>([...skuIds, ...balances.map((b) => b.skuId), ...pending.map((p) => p.skuId)]);
  const skuRows = await tx.sku.findMany({
    where: { id: { in: [...involved] } },
    select: { id: true, categoryId: true, temperatureClass: true, sizeClass: true, weightKg: true },
  });
  const skus = new Map<string, PutawaySku>(
    skuRows.map((s) => [s.id, { id: s.id, categoryId: s.categoryId, temperatureClass: s.temperatureClass, sizeClass: s.sizeClass, weightKg: s.weightKg?.toNumber() ?? null }]),
  );

  const occupancy = new Map<string, { units: number; weightKg: number; skuIds: Set<string> }>();
  const add = (binId: string, skuId: string, qty: number) => {
    const entry = occupancy.get(binId) ?? { units: 0, weightKg: 0, skuIds: new Set<string>() };
    entry.units += qty;
    entry.weightKg += qty * (skus.get(skuId)?.weightKg ?? 0);
    entry.skuIds.add(skuId);
    occupancy.set(binId, entry);
  };
  for (const b of balances) add(b.binId, b.skuId, b._sum.qtyOnHand?.toNumber() ?? 0);
  for (const p of pending) if (p.suggestedBinId) add(p.suggestedBinId, p.skuId, p.qty.toNumber());

  return {
    bins: bins.map((bin) => {
      const occ = occupancy.get(bin.id);
      return {
        id: bin.id,
        code: bin.code,
        zoneId: bin.zoneId,
        zoneType: bin.zone.type,
        zoneTemperature: bin.zone.temperatureClass,
        sizeClass: bin.sizeClass,
        status: bin.status,
        isPickFace: bin.isPickFace,
        allowMixedSku: bin.allowMixedSku,
        maxUnits: bin.maxUnits?.toNumber() ?? null,
        maxWeightKg: bin.maxWeightKg?.toNumber() ?? null,
        pickSequence: bin.pickSequence,
        occupancy: { units: occ?.units ?? 0, weightKg: occ?.weightKg ?? 0, skuIds: [...(occ?.skuIds ?? [])] },
      };
    }),
    rules: rules.map((r) => ({
      name: r.name, priority: r.priority, categoryId: r.categoryId, temperatureClass: r.temperatureClass,
      sizeClass: r.sizeClass, targetZoneId: r.targetZoneId, preferPickFace: r.preferPickFace,
    })),
    skus,
    settings: new Map(settingRows.map((s) => [s.skuId, { defaultPickBinId: s.defaultPickBinId, preferredZoneId: s.preferredZoneId }])),
  };
}

/**
 * The hard rules for putting stock into a bin, however the person got there (a putaway task, a transfer receipt…):
 * the right kind of zone for the stock's status, the SKU's temperature class, the bin's size, and room left by
 * units and weight, and no mixing of SKUs in a single-SKU bin. Throws the matching DomainError.
 *
 * The caller must hold the bin's row lock (`SELECT … FROM bins … FOR UPDATE`) so two people cannot both fit
 * into the last free space.
 */
export async function assertBinAccepts(
  tx: Tx,
  input: {
    bin: Bin & { zone: Zone };
    sku: Sku;
    qty: number;
    stockStatus: "AVAILABLE" | "QUARANTINE" | "DAMAGED";
    /** Units of this stock that the occupancy figures already count in this bin (a task's own reservation). */
    ownReservedUnits?: number;
  },
): Promise<void> {
  const { bin, sku, qty, stockStatus } = input;
  const wanted = { AVAILABLE: ["STORAGE", "PICKING"], QUARANTINE: ["QUARANTINE"], DAMAGED: ["DAMAGED"] } as const;
  if (bin.status !== "ACTIVE" || !bin.zone.isActive) throw new DomainError("binBlocked");
  if (!(wanted[stockStatus] as readonly string[]).includes(bin.zone.type)) throw new DomainError("binWrongZone");
  if (stockStatus === "AVAILABLE") {
    if (bin.zone.temperatureClass !== sku.temperatureClass) throw new DomainError("binWrongTemperature");
    if (!sizeFits(bin.sizeClass, sku.sizeClass)) throw new DomainError("binTooSmall");
  }

  const context = await loadPutawayContext(tx, bin.warehouseId, [sku.id]);
  const candidate = context.bins.find((b) => b.id === bin.id);
  const skuForFit = context.skus.get(sku.id) as PutawaySku | undefined;
  if (!candidate || !skuForFit) throw new DomainError("invalidState");

  // Capacity and single-SKU rules apply to EVERY destination, a suggested bin included: its space may have been
  // taken since the suggestion was made.
  const own = input.ownReservedUnits ?? 0;
  const measured = {
    ...candidate,
    occupancy: {
      units: candidate.occupancy.units - own,
      weightKg: candidate.occupancy.weightKg - own * (skuForFit.weightKg ?? 0),
      skuIds: candidate.occupancy.skuIds,
    },
  };
  if (capacityLeft(measured, skuForFit) < qty) throw new DomainError("binFull");
  if (!candidate.allowMixedSku && candidate.occupancy.skuIds.some((id) => id !== sku.id)) throw new DomainError("binSingleSku");
}

// ── execution ────────────────────────────────────────────────────────────────

/** Operators claim a task by starting it; managers and controllers may take over. */
export async function startPutawayTask(actor: Actor, taskId: string): Promise<void> {
  requireCan(actor, "inbound.putaway");
  await getDb().$transaction(async (tx) => {
    const task = await tx.putawayTask.findUnique({ where: { id: taskId }, select: { id: true, warehouseId: true, status: true, assignedToId: true } });
    if (!task) throw new DomainError("notFound");
    requireWarehouse(actor, task.warehouseId);
    if (task.status !== "PENDING" && task.status !== "IN_PROGRESS") throw new DomainError("putawayNotOpen");
    if (task.assignedToId && task.assignedToId !== actor.id && actor.role === "OPERATOR") throw new DomainError("taskAssignedToOther");

    // Claim atomically: if two operators press Start together, exactly one of them gets the task.
    const claimed = await tx.putawayTask.updateMany({
      where: {
        id: taskId,
        status: { in: ["PENDING", "IN_PROGRESS"] },
        ...(actor.role === "OPERATOR" ? { OR: [{ assignedToId: null }, { assignedToId: actor.id }] } : {}),
      },
      data: { status: "IN_PROGRESS", assignedToId: actor.id, startedAt: new Date() },
    });
    if (claimed.count !== 1) throw new DomainError("taskAssignedToOther");
  });
}

export interface CompletePutawayInput {
  taskId: string;
  /** Scanned bin label, or the bin code typed in. */
  binCode: string;
  /** Scanned item barcode; when present it must match the task's SKU. */
  itemCode?: string;
}

export async function completePutawayTask(actor: Actor, input: CompletePutawayInput): Promise<{ binCode: string; overridden: boolean; grnCompleted: boolean }> {
  requireCan(actor, "inbound.putaway");
  // Scanning the item proves the right goods are in hand. That is a rule of the service, not only of the screen.
  if (!input.itemCode?.trim()) throw new DomainError("itemMismatch");

  return getDb().$transaction(async (tx) => {
    // Serialise everything that touches this receipt, in the same order as receiving and QC (receipt first):
    // a double submit of one task, two tasks of one receipt finishing together, and the "last task completes
    // the receipt" count would otherwise all race.
    const probe = await tx.putawayTask.findUnique({
      where: { id: input.taskId },
      select: { goodsReceiptLine: { select: { goodsReceiptId: true } } },
    });
    if (!probe) throw new DomainError("notFound");
    const receiptId = probe.goodsReceiptLine?.goodsReceiptId;
    if (receiptId) await tx.$queryRaw`SELECT 1 FROM goods_receipts WHERE id = ${receiptId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 FROM putaway_tasks WHERE id = ${input.taskId}::uuid FOR UPDATE`;

    // Read the task only now, under the locks, so a concurrent completion is seen.
    const task = await tx.putawayTask.findUnique({
      where: { id: input.taskId },
      include: { sku: true, goodsReceiptLine: { include: { goodsReceipt: true } } },
    });
    if (!task) throw new DomainError("notFound");
    requireWarehouse(actor, task.warehouseId);
    if (task.status !== "PENDING" && task.status !== "IN_PROGRESS") throw new DomainError("putawayNotOpen");
    if (task.assignedToId && task.assignedToId !== actor.id && actor.role === "OPERATOR") throw new DomainError("taskAssignedToOther");
    if (!task.fromBinId) throw new DomainError("invalidState");

    const scanned = await resolveSkuCode(tx, task.warehouseId, input.itemCode ?? "");
    if (!scanned || scanned.sku.id !== task.skuId) throw new DomainError("itemMismatch");

    const bin = await resolveBin(tx, task.warehouseId, input.binCode);
    if (!bin) throw new DomainError("binNotFound");
    if (bin.status !== "ACTIVE" || !bin.zone.isActive) throw new DomainError("binBlocked");
    // Lock the destination while its occupancy is measured and the stock is added, so two putaways
    // (even from different receipts) cannot both fit into the last free space.
    await tx.$queryRaw`SELECT 1 FROM bins WHERE id = ${bin.id}::uuid FOR UPDATE`;

    const stockStatus = task.stockStatus === "AVAILABLE" || task.stockStatus === "QUARANTINE" || task.stockStatus === "DAMAGED" ? task.stockStatus : null;
    if (!stockStatus) throw new DomainError("invalidState");
    const qty = task.qty;

    // A different bin than suggested is allowed (the shelf may be full in real life) as long as the goods can
    // safely live there. This task's own reservation is counted on its suggested bin, so it is handed back.
    await assertBinAccepts(tx, {
      bin,
      sku: task.sku,
      qty: qty.toNumber(),
      stockStatus,
      ownReservedUnits: bin.id === task.suggestedBinId ? qty.toNumber() : 0,
    });

    const now = new Date();
    const grnLine = task.goodsReceiptLine;
    const isSerial = task.sku.trackingType === "SERIAL";
    const base = {
      warehouseId: task.warehouseId,
      skuId: task.skuId,
      batchId: task.batchId,
      referenceType: "PUTAWAY_TASK" as const,
      referenceId: task.id,
      referenceNo: grnLine?.goodsReceipt.grnNumber,
      performedById: actor.id,
      occurredAt: now,
    };

    // Move the stock: receiving bin → chosen bin (same stock status).
    if (isSerial) {
      if (!grnLine) throw new DomainError("invalidState");
      // Which serials does THIS task cover? The ledger knows: QC moved each serial into exactly
      // one status bucket. (Serial status alone cannot tell "damaged" from "quarantined".)
      const placed = await tx.stockLedger.findMany({
        where: {
          referenceType: "GOODS_RECEIPT",
          referenceId: grnLine.goodsReceiptId,
          movementType: "STATUS_CHANGE",
          stockStatus,
          qtyChange: { gt: 0 },
          serialNumber: { goodsReceiptLineId: grnLine.id, binId: task.fromBinId },
        },
        select: { serialNumberId: true },
        orderBy: { seq: "asc" },
        take: qty.toNumber(),
      });
      if (placed.length !== qty.toNumber()) throw new DomainError("invalidState");

      for (const { serialNumberId } of placed) {
        if (!serialNumberId) throw new DomainError("invalidState");
        const correlationId = randomUUID();
        await postMovement(tx, { ...base, binId: task.fromBinId, status: stockStatus, qty: -1, type: "PUTAWAY", correlationId, serialNumberId });
        await postMovement(tx, { ...base, binId: bin.id, status: stockStatus, qty: 1, type: "PUTAWAY", correlationId, serialNumberId });
        await tx.serialNumber.update({ where: { id: serialNumberId }, data: { binId: bin.id } });
      }
    } else {
      const correlationId = randomUUID();
      await postMovement(tx, { ...base, binId: task.fromBinId, status: stockStatus, qty: qty.neg(), type: "PUTAWAY", correlationId });
      await postMovement(tx, { ...base, binId: bin.id, status: stockStatus, qty, type: "PUTAWAY", correlationId });
    }

    const overridden = !!task.suggestedBinId && bin.id !== task.suggestedBinId;
    const startedAt = task.startedAt ?? now;
    // Compare-and-set: the status was verified under the lock, and this makes the guarantee explicit.
    const closed = await tx.putawayTask.updateMany({
      where: { id: task.id, status: { in: ["PENDING", "IN_PROGRESS"] } },
      data: { status: "COMPLETED", actualBinId: bin.id, assignedToId: task.assignedToId ?? actor.id, startedAt, completedAt: now },
    });
    if (closed.count !== 1) throw new DomainError("putawayNotOpen");

    await tx.laborLog.create({
      data: {
        userId: actor.id,
        warehouseId: task.warehouseId,
        activity: "PUTAWAY",
        referenceType: "PUTAWAY_TASK",
        referenceId: task.id,
        startedAt,
        endedAt: now,
        durationSeconds: Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000)),
        units: qty,
      },
    });

    await auditAs(tx, actor, {
      action: "putaway.complete",
      entityType: "PutawayTask",
      entityId: task.id,
      warehouseId: task.warehouseId,
      after: { bin: bin.code, qty: qty.toString(), overridden },
      metadata: overridden ? { suggestedBinId: task.suggestedBinId } : undefined,
    });

    // When the last task of the receipt is done, the receipt itself is complete.
    let grnCompleted = false;
    const grn = grnLine?.goodsReceipt;
    if (grn) {
      const remaining = await tx.putawayTask.count({
        where: { goodsReceiptLine: { goodsReceiptId: grn.id }, status: { in: ["PENDING", "IN_PROGRESS"] } },
      });
      if (remaining === 0) {
        const done = await tx.goodsReceipt.updateMany({ where: { id: grn.id, status: "PUTAWAY_PENDING" }, data: { status: "COMPLETED", completedAt: now } });
        grnCompleted = done.count > 0;
        if (grnCompleted) {
          await enqueueEvent(tx, {
            aggregateType: "GoodsReceipt",
            aggregateId: grn.id,
            eventType: "grn.completed",
            dedupeKey: `grn.completed:${grn.id}`,
            warehouseId: grn.warehouseId,
            correlationId: grn.grnNumber,
            payload: { grnNumber: grn.grnNumber, completedAt: now.toISOString() },
          });
          if (grn.purchaseOrderId) await recomputePurchaseOrderStatus(tx, grn.purchaseOrderId);
        }
      }
    }

    return { binCode: bin.code, overridden, grnCompleted };
  });
}
