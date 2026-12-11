import { randomUUID } from "node:crypto";

import { Prisma, type PickStrategy } from "@/generated/prisma/client";

import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { resolveBin, resolveSkuCode } from "../inbound/lookup";
import { postMovement, postTransfer } from "../inventory/posting";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

import { findStagingBin } from "./common";
import { refreshOrderStatus, settleWave } from "./orders";
import { PRIORITY_RANK } from "./sla";
import { assignRoute } from "./route";

/**
 * Wave planning and route-optimised picking.
 *
 *   wave:  OPEN → RELEASED → IN_PROGRESS → COMPLETED        (CANCELLED while nothing has been picked)
 *   task:  PENDING → ASSIGNED → IN_PROGRESS → COMPLETED | SHORT_PICKED        (CANCELLED)
 *
 * One pick task per reservation. A task is confirmed by scanning the bin and the item; the stock then moves from the
 * shelf to the outbound staging bin and the reservation is consumed. Picking less than asked is a short pick: the
 * missing part is un-reserved (the shelf is not as full as the books say, so a count should follow) and the order
 * falls back to PARTIALLY_ALLOCATED instead of silently re-reserving the same empty bin.
 */

/** How many orders one wave takes at most, by strategy. */
export const WAVE_LIMITS: Record<PickStrategy, number> = { SINGLE_ORDER: 1, BATCH: 10, WAVE: 50 };

const OPEN_TASK = ["PENDING", "ASSIGNED", "IN_PROGRESS"] as const;

export interface CreateWaveInput {
  warehouseId: string;
  strategy: PickStrategy;
  /** Specific orders to wave; when omitted the most urgent waiting orders are taken. */
  orderIds?: string[];
  notes?: string | null;
}

/** Reservations that have no pick task yet, grouped by order, for orders that are ready to be picked. */
async function wavable(tx: Tx, warehouseId: string, orderIds?: string[]) {
  const orders = await tx.salesOrder.findMany({
    where: { warehouseId, status: { in: ["ALLOCATED", "PARTIALLY_ALLOCATED"] }, ...(orderIds ? { id: { in: orderIds } } : {}) },
    select: {
      id: true, orderNumber: true, slaDueAt: true, priority: true,
      lines: { select: { id: true, allocations: { where: { status: "ACTIVE", pickTask: null }, include: { bin: { select: { code: true, pickSequence: true } } } } } },
    },
  });
  return orders
    .map((o) => ({ ...o, allocations: o.lines.flatMap((l) => l.allocations.map((a) => ({ ...a, salesOrderLineId: l.id }))) }))
    .filter((o) => o.allocations.length > 0)
    .sort((a, b) => a.slaDueAt.getTime() - b.slaDueAt.getTime() || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id.localeCompare(b.id));
}

export async function createWave(actor: Actor, input: CreateWaveInput): Promise<{ id: string; waveNumber: string; orders: number; tasks: number }> {
  requireCan(actor, "outbound.manage");
  requireWarehouse(actor, input.warehouseId);
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 500) throw new DomainError("tooLong");

  return getDb().$transaction(async (tx) => {
    const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { id: true, code: true } });
    if (!warehouse) throw new DomainError("warehouseRequired");

    // Serialise wave creation per warehouse: two managers can never both take the same reservations.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"pick-wave:" + warehouse.id}, 0))`;

    if (input.orderIds && new Set(input.orderIds).size > WAVE_LIMITS[input.strategy]) throw new DomainError("waveTooManyOrders", { max: WAVE_LIMITS[input.strategy] });
    // Lock the candidate orders (in id order) and read their reservations again under the lock: a cancel or a
    // short-close that commits in between can no longer leave tasks on reservations that were just released.
    const preview = (await wavable(tx, warehouse.id, input.orderIds)).slice(0, input.orderIds ? undefined : WAVE_LIMITS[input.strategy]);
    if (preview.length > 0) {
      await tx.$queryRaw`SELECT 1 FROM sales_orders WHERE id = ANY(${preview.map((o) => o.id)}::uuid[]) ORDER BY id FOR UPDATE`;
    }
    let candidates = await wavable(tx, warehouse.id, input.orderIds);
    if (input.orderIds && candidates.length !== new Set(input.orderIds).size) throw new DomainError("waveOrderNotReady");
    candidates = candidates.slice(0, input.orderIds ? undefined : WAVE_LIMITS[input.strategy]);
    if (input.strategy === "SINGLE_ORDER" && candidates.length > 1) throw new DomainError("waveSingleOrder");
    if (candidates.length === 0) throw new DomainError("waveNothingToPick");

    const now = new Date();
    const wave = await tx.pickWave.create({
      data: { waveNumber: await nextNumber(tx, "PW", warehouse.code, now), warehouseId: warehouse.id, strategy: input.strategy, status: "OPEN", notes, createdById: actor.id },
      select: { id: true, waveNumber: true },
    });

    // One walk through the warehouse for every task of the wave.
    const stops = candidates.flatMap((o) => o.allocations.map((a) => ({ id: a.id, binCode: a.bin.code, pickSequence: a.bin.pickSequence })));
    const route = assignRoute(stops);
    const ordered = candidates.flatMap((o) => o.allocations.map((a) => ({ order: o, allocation: a }))).sort((a, b) => (route.get(a.allocation.id) ?? 0) - (route.get(b.allocation.id) ?? 0));
    for (const { order, allocation } of ordered) {
      await tx.pickTask.create({
        data: {
          taskNumber: await nextNumber(tx, "PT", warehouse.code, now),
          warehouseId: warehouse.id, waveId: wave.id, salesOrderId: order.id, salesOrderLineId: allocation.salesOrderLineId,
          allocationId: allocation.id, skuId: allocation.skuId, batchId: allocation.batchId, binId: allocation.binId,
          qtyToPick: allocation.qty, routeSequence: route.get(allocation.id) ?? 0,
        },
      });
    }
    await auditAs(tx, actor, {
      action: "wave.create", entityType: "PickWave", entityId: wave.id, warehouseId: warehouse.id,
      after: { waveNumber: wave.waveNumber, strategy: input.strategy, orders: candidates.length, tasks: ordered.length },
    });
    return { ...wave, orders: candidates.length, tasks: ordered.length };
  });
}

async function lockWave(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM pick_waves WHERE id = ${id}::uuid FOR UPDATE`;
  const wave = await tx.pickWave.findUnique({ where: { id } });
  if (!wave) throw new DomainError("notFound");
  return wave;
}

/** Make the wave's tasks available to pickers; its orders move to PICKING. */
export async function releaseWave(actor: Actor, waveId: string): Promise<void> {
  requireCan(actor, "outbound.manage");
  await getDb().$transaction(async (tx) => {
    const wave = await lockWave(tx, waveId);
    requireWarehouse(actor, wave.warehouseId);
    if (wave.status !== "OPEN") throw new DomainError("invalidState");
    await tx.pickWave.update({ where: { id: waveId }, data: { status: "RELEASED", releasedAt: new Date() } });
    const orders = await tx.pickTask.findMany({ where: { waveId, status: { in: [...OPEN_TASK] } }, select: { salesOrderId: true }, distinct: ["salesOrderId"] });
    for (const { salesOrderId } of orders) await refreshOrderStatus(tx, salesOrderId);
    await auditAs(tx, actor, { action: "wave.release", entityType: "PickWave", entityId: waveId, warehouseId: wave.warehouseId, before: { status: "OPEN" }, after: { status: "RELEASED" } });
  });
}

/** Withdraw a wave nobody has picked from: its tasks disappear and the reservations wait for the next wave. */
export async function cancelWave(actor: Actor, waveId: string): Promise<void> {
  requireCan(actor, "outbound.manage");
  await getDb().$transaction(async (tx) => {
    const wave = await lockWave(tx, waveId);
    requireWarehouse(actor, wave.warehouseId);
    if (wave.status === "COMPLETED" || wave.status === "CANCELLED") throw new DomainError("invalidState");
    // Lock the open tasks first so a pick being confirmed right now is seen (and blocks the cancel) instead of overwritten.
    await tx.$queryRaw`SELECT 1 FROM pick_tasks WHERE "waveId" = ${waveId}::uuid AND status IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS') ORDER BY id FOR UPDATE`;
    if ((await tx.pickTask.count({ where: { waveId, status: { in: ["COMPLETED", "SHORT_PICKED"] } } })) > 0) throw new DomainError("waveHasPicks");

    const tasks = await tx.pickTask.findMany({ where: { waveId, status: { in: [...OPEN_TASK] } }, select: { id: true, salesOrderId: true } });
    await tx.pickTask.updateMany({ where: { id: { in: tasks.map((t) => t.id) }, status: { in: [...OPEN_TASK] } }, data: { status: "CANCELLED", allocationId: null } });
    await tx.pickWave.update({ where: { id: waveId }, data: { status: "CANCELLED" } });
    for (const orderId of new Set(tasks.map((t) => t.salesOrderId))) await refreshOrderStatus(tx, orderId);
    await auditAs(tx, actor, { action: "wave.cancel", entityType: "PickWave", entityId: waveId, warehouseId: wave.warehouseId, before: { status: wave.status }, after: { status: "CANCELLED", tasks: tasks.length } });
  });
}

// ── picker's side ────────────────────────────────────────────────────────────

async function lockTask(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM pick_tasks WHERE id = ${id}::uuid FOR UPDATE`;
  const task = await tx.pickTask.findUnique({
    where: { id },
    include: { sku: true, bin: true, wave: { select: { id: true, status: true } }, salesOrderLine: { select: { id: true } } },
  });
  if (!task) throw new DomainError("notFound");
  return task;
}

/** A picker may work on a task that is free or already theirs; a manager may also take one over. */
function assertWorkable(actor: Actor, task: { status: string; assignedToId: string | null; wave: { status: string } | null }) {
  if (!(OPEN_TASK as readonly string[]).includes(task.status)) throw new DomainError("invalidState");
  if (!task.wave || (task.wave.status !== "RELEASED" && task.wave.status !== "IN_PROGRESS")) throw new DomainError("waveNotReleased");
  const manager = actor.role === "WAREHOUSE_MANAGER" || actor.role === "SUPER_ADMIN";
  if (task.assignedToId && task.assignedToId !== actor.id && !manager) throw new DomainError("taskAssignedToOther");
}

/**
 * Hand the picker the next task on the route: their own unfinished one first, otherwise the free task with the
 * lowest route sequence of the oldest released wave. Concurrent pickers never receive the same task.
 */
export async function claimNextTask(actor: Actor, warehouseId: string): Promise<{ taskId: string } | null> {
  requireCan(actor, "outbound.pick");
  requireWarehouse(actor, warehouseId);
  return getDb().$transaction(async (tx) => {
    const mine = await tx.pickTask.findFirst({
      where: { warehouseId, assignedToId: actor.id, status: { in: ["ASSIGNED", "IN_PROGRESS"] }, wave: { status: { in: ["RELEASED", "IN_PROGRESS"] } } },
      orderBy: [{ wave: { releasedAt: "asc" } }, { routeSequence: "asc" }],
      select: { id: true },
    });
    if (mine) return { taskId: mine.id };

    const [free] = await tx.$queryRaw<{ id: string }[]>`
      SELECT t.id FROM pick_tasks t
        JOIN pick_waves w ON w.id = t."waveId"
       WHERE t."warehouseId" = ${warehouseId}::uuid AND t.status = 'PENDING' AND t."assignedToId" IS NULL AND w.status IN ('RELEASED', 'IN_PROGRESS')
       ORDER BY w."releasedAt" ASC, t."routeSequence" ASC, t.id ASC
       LIMIT 1 FOR UPDATE OF t SKIP LOCKED`;
    if (!free) return null;
    const now = new Date();
    await tx.pickTask.update({ where: { id: free.id }, data: { status: "IN_PROGRESS", assignedToId: actor.id, assignedAt: now, startedAt: now } });
    const task = await tx.pickTask.findUniqueOrThrow({ where: { id: free.id }, select: { waveId: true } });
    if (task.waveId) await tx.pickWave.updateMany({ where: { id: task.waveId, status: "RELEASED" }, data: { status: "IN_PROGRESS" } });
    return { taskId: free.id };
  });
}

/** Start (or resume) a specific task. */
export async function startTask(actor: Actor, taskId: string): Promise<void> {
  requireCan(actor, "outbound.pick");
  await getDb().$transaction(async (tx) => {
    const task = await lockTask(tx, taskId);
    requireWarehouse(actor, task.warehouseId);
    assertWorkable(actor, task);
    if (task.status === "IN_PROGRESS" && task.assignedToId === actor.id) return;
    const now = new Date();
    await tx.pickTask.update({ where: { id: taskId }, data: { status: "IN_PROGRESS", assignedToId: actor.id, assignedAt: task.assignedAt ?? now, startedAt: now } });
    if (task.waveId) await tx.pickWave.updateMany({ where: { id: task.waveId, status: "RELEASED" }, data: { status: "IN_PROGRESS" } });
  });
}

export interface ConfirmPickInput {
  taskId: string;
  /** What the picker scanned (or typed) at the shelf. */
  binCode: string;
  itemCode: string;
  /** Units actually taken; less than asked is a short pick, zero means nothing was there. */
  qty: number;
  /** Serial-numbered goods: every unit's serial number. */
  serialNos?: string[];
}

export interface ConfirmPickResult {
  short: number;
  orderStatus: string;
}

/** Confirm a pick: both scans must match the task; stock moves shelf → staging, the reservation is consumed. */
export async function confirmPick(actor: Actor, input: ConfirmPickInput): Promise<ConfirmPickResult> {
  requireCan(actor, "outbound.pick");
  if (!isValidQuantity(input.qty, true)) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const task = await lockTask(tx, input.taskId);
    requireWarehouse(actor, task.warehouseId);
    assertWorkable(actor, task);

    // Lock order everywhere: task → order line → shelf balances. (A manual re-reservation of the same line takes the
    // line lock first, so the two can never wait on each other.)
    await tx.$queryRaw`SELECT 1 FROM sales_order_lines WHERE id = ${task.salesOrderLineId}::uuid FOR UPDATE`;
    // The reservation behind the task must still be alive, its order not cancelled, and the lot still sellable.
    const reservation = task.allocationId ? await tx.stockAllocation.findUnique({ where: { id: task.allocationId }, select: { status: true } }) : null;
    if (!reservation || reservation.status !== "ACTIVE") throw new DomainError("invalidState");
    const live = await tx.salesOrder.findUniqueOrThrow({ where: { id: task.salesOrderId }, select: { status: true } });
    if (live.status === "CANCELLED") throw new DomainError("invalidState");
    const lot = await tx.batch.findUniqueOrThrow({ where: { id: task.batchId }, select: { status: true } });
    if (lot.status !== "AVAILABLE" && input.qty > 0) throw new DomainError("pickLotBlocked");

    // The two scans: the right shelf and the right goods (a case barcode is fine, it resolves to the same SKU).
    const bin = await resolveBin(tx, task.warehouseId, input.binCode);
    if (!bin || bin.id !== task.binId) throw new DomainError("pickWrongBin", { bin: task.bin.code });
    const scanned = await resolveSkuCode(tx, task.warehouseId, input.itemCode);
    if (!scanned || scanned.sku.id !== task.skuId) throw new DomainError("pickWrongItem", { sku: task.sku.code });

    const toPick = task.qtyToPick.sub(task.qtyPicked);
    const qty = new Prisma.Decimal(input.qty);
    if (qty.gt(toPick)) throw new DomainError("pickTooMany", { max: toPick.toNumber() });
    const short = toPick.sub(qty);

    const serial = task.sku.trackingType === "SERIAL";
    const serialNos = [...new Set((input.serialNos ?? []).map((s) => s.trim()).filter(Boolean))];
    if (serial) {
      if (!qty.isInteger()) throw new DomainError("serialQuantityWhole");
      if (serialNos.length !== qty.toNumber()) throw new DomainError("pickSerialCount", { count: qty.toNumber() });
    } else if (serialNos.length > 0) {
      throw new DomainError("pickSerialNotTracked");
    }

    const now = new Date();
    if (qty.gt(0)) {
      const staging = await findStagingBin(tx, task.warehouseId);
      const base = {
        warehouseId: task.warehouseId, skuId: task.skuId, batchId: task.batchId,
        referenceType: "PICK_TASK" as const, referenceId: task.id, referenceNo: task.taskNumber, performedById: actor.id, occurredAt: now,
      };

      if (serial) {
        const units = await tx.$queryRaw<{ id: string; serialNo: string }[]>`
          SELECT id, "serialNo" FROM serial_numbers
           WHERE "skuId" = ${task.skuId}::uuid AND "serialNo" = ANY(${serialNos}::text[]) AND status = 'ALLOCATED'
             AND "salesOrderLineId" = ${task.salesOrderLineId}::uuid AND "binId" = ${task.binId}::uuid AND "batchId" = ${task.batchId}::uuid
           ORDER BY "serialNo" FOR UPDATE`;
        if (units.length !== serialNos.length) throw new DomainError("pickWrongSerial");
        for (const unit of units) {
          const correlationId = randomUUID();
          await postMovement(tx, { ...base, binId: task.binId, status: "AVAILABLE", qty: -1, type: "PICK", consumeAllocated: true, correlationId, serialNumberId: unit.id });
          await postMovement(tx, { ...base, binId: staging.id, status: "AVAILABLE", qty: 1, type: "PICK", correlationId, serialNumberId: unit.id });
          await tx.serialNumber.update({ where: { id: unit.id }, data: { binId: staging.id } });
        }
      } else {
        const correlationId = randomUUID();
        await postMovement(tx, { ...base, binId: task.binId, status: "AVAILABLE", qty: qty.neg(), type: "PICK", consumeAllocated: true, correlationId });
        await postMovement(tx, { ...base, binId: staging.id, status: "AVAILABLE", qty, type: "PICK", correlationId });
      }
    }

    if (short.gt(0)) await unreserveShortfall(tx, task, short, actor.id, now);

    const completed = short.isZero();
    await tx.pickTask.update({
      where: { id: task.id },
      data: {
        status: completed ? "COMPLETED" : "SHORT_PICKED", qtyPicked: task.qtyPicked.add(qty), qtyShort: task.qtyShort.add(short), scanVerified: true,
        assignedToId: task.assignedToId ?? actor.id, assignedAt: task.assignedAt ?? now, startedAt: task.startedAt ?? now, completedAt: now,
      },
    });
    if (task.allocationId) {
      await tx.stockAllocation.update({
        where: { id: task.allocationId },
        data: qty.gt(0) ? { status: "PICKED", qty: task.qtyPicked.add(qty) } : { status: "RELEASED", releasedAt: now },
      });
    }
    if (qty.gt(0)) await tx.salesOrderLine.update({ where: { id: task.salesOrderLineId }, data: { qtyPicked: { increment: qty } } });

    const startedAt = task.startedAt ?? now;
    await tx.laborLog.create({
      data: {
        userId: actor.id, warehouseId: task.warehouseId, activity: "PICKING", referenceType: "PICK_TASK", referenceId: task.id,
        startedAt, endedAt: now, durationSeconds: Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000)), units: Math.round(qty.toNumber()),
      },
    });
    if (task.waveId) await settleWave(tx, task.waveId);
    const orderStatus = await refreshOrderStatus(tx, task.salesOrderId, { attempted: true });

    if (short.gt(0)) {
      const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: task.salesOrderId }, select: { orderNumber: true } });
      await enqueueEvent(tx, {
        aggregateType: "PickTask", aggregateId: task.id, eventType: "pick.short", dedupeKey: `pick.short:${task.id}`,
        warehouseId: task.warehouseId, correlationId: order.orderNumber,
        payload: { task: task.taskNumber, order: order.orderNumber, sku: task.sku.code, bin: task.bin.code, picked: qty.toString(), short: short.toString() },
      });
    }
    await auditAs(tx, actor, {
      action: short.gt(0) ? "pick.short" : "pick.confirm", entityType: "PickTask", entityId: task.id, warehouseId: task.warehouseId,
      after: { task: task.taskNumber, sku: task.sku.code, bin: task.bin.code, picked: qty.toString(), short: short.toString() },
    });
    return { short: short.toNumber(), orderStatus };
  });
}

/**
 * Give back the part of a reservation the picker could not find: the shelf balance, the line and any serial units.
 * The books still say the shelf holds those units, so (for goods that are not serial-numbered) the missing quantity is
 * moved to ON_HOLD at that bin: suspect stock that no order can reserve again until a count settles the difference.
 * Without that, the next reservation run would pick the same empty shelf and the picker would come back short again.
 */
async function unreserveShortfall(
  tx: Tx,
  task: { id: string; taskNumber: string; warehouseId: string; skuId: string; batchId: string; binId: string; salesOrderLineId: string; sku: { trackingType: string } },
  short: Prisma.Decimal,
  actorId: string,
  at: Date,
): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 FROM stock_balances WHERE "binId" = ${task.binId}::uuid AND "skuId" = ${task.skuId}::uuid AND "batchId" = ${task.batchId}::uuid AND status = 'AVAILABLE' FOR UPDATE`;
  const balance = await tx.stockBalance.update({
    where: { binId_skuId_batchId_status: { binId: task.binId, skuId: task.skuId, batchId: task.batchId, status: "AVAILABLE" } },
    data: { qtyAllocated: { decrement: short }, version: { increment: 1 } },
  });
  await tx.salesOrderLine.update({ where: { id: task.salesOrderLineId }, data: { qtyAllocated: { decrement: short } } });
  if (task.sku.trackingType !== "SERIAL") {
    const hold = Prisma.Decimal.min(short, balance.qtyOnHand.sub(balance.qtyAllocated));
    if (hold.gt(0)) {
      await postTransfer(tx, {
        warehouseId: task.warehouseId, skuId: task.skuId, batchId: task.batchId, fromBinId: task.binId, fromStatus: "AVAILABLE", toBinId: task.binId, toStatus: "ON_HOLD", qty: hold,
        type: "STATUS_CHANGE", referenceType: "PICK_TASK", referenceId: task.id, referenceNo: task.taskNumber, note: "Short pick: held until the bin is counted", performedById: actorId, occurredAt: at,
      }, randomUUID());
    }
  }
  if (task.sku.trackingType === "SERIAL") {
    const left = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM serial_numbers
       WHERE "salesOrderLineId" = ${task.salesOrderLineId}::uuid AND "binId" = ${task.binId}::uuid AND "batchId" = ${task.batchId}::uuid AND status = 'ALLOCATED'
       ORDER BY "serialNo" DESC LIMIT ${Math.round(short.toNumber())}::int FOR UPDATE`;
    if (left.length > 0) await tx.serialNumber.updateMany({ where: { id: { in: left.map((u) => u.id) } }, data: { status: "IN_STOCK", salesOrderLineId: null } });
  }
}
