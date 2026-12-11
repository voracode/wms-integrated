import { Prisma, type OrderPriority } from "@/generated/prisma/client";

import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { allocateStock, releaseAllocations } from "../inventory/allocation";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";
import { isValidQuantity } from "../quantity";

/**
 * Sales orders: entry, reservation (FEFO/FIFO), cancellation and the status that follows the work.
 *
 *   PENDING → ALLOCATED | PARTIALLY_ALLOCATED | BACKORDER → PICKING → PICKED → PACKING → PACKED → SHIPPED → DELIVERED
 *                                  (CANCELLED before anything is picked · RETURNED once everything came back)
 *
 * `refreshOrderStatus` is the one place that derives the early statuses from the facts (lines, reservations, pick
 * tasks), so every service that changes those facts just calls it.
 */

export const MAX_ORDER_LINES = 200;

/** Statuses from which the pick/pack/ship services take over: this module no longer rewrites them. */
const LATE_STATUSES = ["PACKING", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"] as const;
const isLate = (status: string): boolean => (LATE_STATUSES as readonly string[]).includes(status);

export interface OrderLineInput {
  skuId: string;
  qty: number;
  /** Defaults to the SKU's list price. */
  unitPrice?: number;
  /** The channel's own id of the line, echoed back on `order.shipped`. */
  externalLineId?: string;
}

export interface CreateOrderInput {
  salesChannelId: string;
  externalOrderId: string;
  warehouseId: string;
  priority: OrderPriority;
  orderedAt?: Date;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  shipToName: string;
  shipToPhone?: string | null;
  shipToLine1: string;
  shipToLine2?: string | null;
  shipToCity?: string | null;
  shipToMunicipality?: string | null;
  shipToPostalCode?: string | null;
  shipToCountry?: string;
  shippingMethod?: string | null;
  preferredCourierId?: string | null;
  shippingFee?: number;
  notes?: string | null;
  lines: OrderLineInput[];
  /** Reserve stock straight away (the default for orders arriving from a channel). */
  allocate?: boolean;
}

/** The facts of one order line that decide what still has to happen to it. */
export function lineNeed(line: { qtyOrdered: Prisma.Decimal; qtyCancelled: Prisma.Decimal }): Prisma.Decimal {
  return line.qtyOrdered.sub(line.qtyCancelled);
}

async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`;
  const order = await tx.salesOrder.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" }, include: { sku: true } } } });
  if (!order) throw new DomainError("notFound");
  return order;
}
export { lockOrder };

// ── entry ────────────────────────────────────────────────────────────────────

/** Create an order inside the caller's transaction (used by the screen now and by the REST API in Phase 6). */
export async function createSalesOrderTx(tx: Tx, input: CreateOrderInput, actor: Actor | null): Promise<{ id: string; orderNumber: string; allocated: boolean }> {
  if (input.lines.length === 0) throw new DomainError("orderNeedsLines");
  if (input.lines.length > MAX_ORDER_LINES) throw new DomainError("orderTooManyLines", { max: MAX_ORDER_LINES });

  const [channel, warehouse] = await Promise.all([
    tx.salesChannel.findFirst({ where: { id: input.salesChannelId, isActive: true } }),
    tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { id: true, code: true, businessUnitId: true } }),
  ]);
  if (!channel) throw new DomainError("channelRequired");
  if (!warehouse) throw new DomainError("warehouseRequired");
  // A channel sells the stock of its own unit, shipped from that unit's warehouses.
  if (channel.businessUnitId !== warehouse.businessUnitId) throw new DomainError("businessUnitMismatch");
  if (actor) requireWarehouse(actor, warehouse.id);
  if (input.preferredCourierId && !(await tx.courier.findFirst({ where: { id: input.preferredCourierId, isActive: true }, select: { id: true } }))) {
    throw new DomainError("courierRequired");
  }

  // The same SKU twice is one line.
  const wanted = new Map<string, { qty: number; unitPrice?: number; externalLineId?: string }>();
  const lineIds = new Map<string, string>();
  for (const line of input.lines) {
    if (!isValidQuantity(line.qty)) throw new DomainError("invalidQuantity");
    if (line.unitPrice !== undefined && !(Number.isFinite(line.unitPrice) && line.unitPrice >= 0 && line.unitPrice < 1e9)) throw new DomainError("invalidPrice");
    const known = wanted.get(line.skuId);
    // Two lines of one SKU become one line, which needs one price: different prices cannot be merged honestly.
    if (known && known.unitPrice !== line.unitPrice) throw new DomainError("orderPriceMismatch");
    // ... and one channel line id: two different ids cannot both be echoed back on one line.
    if (known && known.externalLineId !== line.externalLineId) throw new DomainError("orderLineIdMismatch");
    // One channel line id names one line.
    if (line.externalLineId !== undefined) {
      const owner = lineIds.get(line.externalLineId);
      if (owner !== undefined && owner !== line.skuId) throw new DomainError("orderLineIdDuplicate");
      lineIds.set(line.externalLineId, line.skuId);
    }
    wanted.set(line.skuId, { qty: (known?.qty ?? 0) + line.qty, unitPrice: line.unitPrice, externalLineId: line.externalLineId });
  }
  if (input.shippingFee !== undefined && !(Number.isFinite(input.shippingFee) && input.shippingFee >= 0 && input.shippingFee < 1e9)) throw new DomainError("invalidPrice");
  const skus = await tx.sku.findMany({ where: { id: { in: [...wanted.keys()] }, status: "ACTIVE" } });
  if (skus.length !== wanted.size) throw new DomainError("skuNotOrderable");
  if (skus.some((s) => s.businessUnitId !== warehouse.businessUnitId)) throw new DomainError("businessUnitMismatch");
  for (const sku of skus) {
    const qty = wanted.get(sku.id)!.qty;
    if (!isValidQuantity(qty)) throw new DomainError("invalidQuantity");
    if (sku.trackingType === "SERIAL" && !Number.isInteger(qty)) throw new DomainError("serialQuantityWhole");
  }

  const orderedAt = input.orderedAt ?? new Date();
  const priced = skus
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((sku) => {
      const entry = wanted.get(sku.id)!;
      const unitPrice = new Prisma.Decimal(entry.unitPrice ?? sku.listPrice);
      if (unitPrice.mul(entry.qty).abs().gte(1e15)) throw new DomainError("invalidPrice");
      return { sku, qty: new Prisma.Decimal(entry.qty), unitPrice, lineTotal: unitPrice.mul(entry.qty).toDecimalPlaces(2), externalLineId: entry.externalLineId ?? null };
    });
  const subtotal = priced.reduce((sum, l) => sum.add(l.lineTotal), new Prisma.Decimal(0));
  const shippingFee = new Prisma.Decimal(input.shippingFee ?? 0).toDecimalPlaces(2);

  let order;
  try {
    order = await tx.salesOrder.create({
      data: {
        orderNumber: await nextNumber(tx, "SO", "GLOBAL", orderedAt),
        salesChannelId: channel.id,
        externalOrderId: input.externalOrderId,
        warehouseId: warehouse.id,
        status: "PENDING",
        priority: input.priority,
        fulfilment: channel.fulfilment,
        orderedAt,
        slaDueAt: new Date(orderedAt.getTime() + channel.slaHours * 3_600_000),
        customerName: input.customerName,
        customerEmail: input.customerEmail ?? null,
        customerPhone: input.customerPhone ?? null,
        shipToName: input.shipToName,
        shipToPhone: input.shipToPhone ?? null,
        shipToLine1: input.shipToLine1,
        shipToLine2: input.shipToLine2 ?? null,
        shipToCity: input.shipToCity ?? null,
        shipToMunicipality: input.shipToMunicipality ?? null,
        shipToPostalCode: input.shipToPostalCode ?? null,
        shipToCountry: input.shipToCountry ?? "TL",
        shippingMethod: input.shippingMethod ?? null,
        preferredCourierId: input.preferredCourierId ?? null,
        subtotal,
        shippingFee,
        totalAmount: subtotal.add(shippingFee),
        notes: input.notes ?? null,
        lines: {
          create: priced.map((l, i) => ({ lineNo: i + 1, skuId: l.sku.id, qtyOrdered: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal, externalLineId: l.externalLineId })),
        },
      },
      select: { id: true, orderNumber: true },
    });
  } catch (error) {
    // One order per (channel, external id): a retry of the same channel message never creates a second order.
    if ((error as { code?: string }).code === "P2002") throw new DomainError("orderDuplicate");
    throw error;
  }

  await enqueueEvent(tx, {
    aggregateType: "SalesOrder",
    aggregateId: order.id,
    eventType: "order.received",
    dedupeKey: `order.received:${order.id}`,
    warehouseId: warehouse.id,
    correlationId: order.orderNumber,
    payload: { orderNumber: order.orderNumber, channel: channel.code, externalOrderId: input.externalOrderId },
  });
  if (actor) {
    await auditAs(tx, actor, {
      action: "order.create", entityType: "SalesOrder", entityId: order.id, warehouseId: warehouse.id,
      after: { orderNumber: order.orderNumber, channel: channel.code, lines: priced.length, total: subtotal.add(shippingFee).toFixed(2) },
    });
  }

  let allocated = false;
  if (input.allocate) {
    const result = await allocateOrderTx(tx, order.id);
    allocated = result.allocated > 0;
  }
  return { ...order, allocated };
}

export async function createSalesOrder(actor: Actor, input: CreateOrderInput): Promise<{ id: string; orderNumber: string; allocated: boolean }> {
  requireCan(actor, "outbound.manage");
  return getDb().$transaction((tx) => createSalesOrderTx(tx, input, actor));
}

// ── reservation ──────────────────────────────────────────────────────────────

/**
 * Reserve stock for everything the order still needs (FEFO / FIFO per SKU). Partial reservation is normal: what is
 * missing stays open and the order waits as PARTIALLY_ALLOCATED or BACKORDER until stock arrives.
 */
export async function allocateOrderTx(tx: Tx, orderId: string): Promise<{ allocated: number; open: number }> {
  const order = await lockOrder(tx, orderId);
  if (isLate(order.status) || order.status === "PICKED") throw new DomainError("invalidState");

  let allocated = 0;
  // Fixed order (by SKU) so two orders sharing SKUs lock the same balances in the same sequence.
  for (const line of [...order.lines].sort((a, b) => a.skuId.localeCompare(b.skuId))) {
    const open = lineNeed(line).sub(line.qtyAllocated);
    if (open.lte(0)) continue;
    const result = await allocateStock(tx, {
      warehouseId: order.warehouseId, skuId: line.skuId, qty: open.toNumber(), salesOrderLineId: line.id,
    });
    allocated += result.allocated;
  }
  await refreshOrderStatus(tx, orderId, { attempted: true });
  if (allocated > 0 && !order.allocatedAt) await tx.salesOrder.update({ where: { id: orderId }, data: { allocatedAt: new Date() } });

  const after = await tx.salesOrderLine.findMany({ where: { salesOrderId: orderId }, select: { qtyOrdered: true, qtyCancelled: true, qtyAllocated: true } });
  const open = after.reduce((sum, l) => sum.add(Prisma.Decimal.max(0, lineNeed(l).sub(l.qtyAllocated))), new Prisma.Decimal(0));
  return { allocated, open: open.toNumber() };
}

export async function allocateOrder(actor: Actor, orderId: string): Promise<{ allocated: number; open: number }> {
  requireCan(actor, "outbound.manage");
  return getDb().$transaction(async (tx) => {
    const order = await tx.salesOrder.findUnique({ where: { id: orderId }, select: { warehouseId: true } });
    if (!order) throw new DomainError("notFound");
    requireWarehouse(actor, order.warehouseId);
    const result = await allocateOrderTx(tx, orderId);
    await auditAs(tx, actor, { action: "order.allocate", entityType: "SalesOrder", entityId: orderId, warehouseId: order.warehouseId, after: result });
    return result;
  });
}

/**
 * Try to reserve stock for every order still waiting in a warehouse, the most urgent first (call it after goods are
 * put away). Orders are handled one transaction each, so one problem never blocks the rest.
 */
export async function allocateWaitingOrders(actor: Actor, warehouseId: string): Promise<{ orders: number; fullyAllocated: number }> {
  requireCan(actor, "outbound.manage");
  requireWarehouse(actor, warehouseId);
  const db = getDb();
  const waiting = await db.salesOrder.findMany({
    where: { warehouseId, status: { in: ["PENDING", "PARTIALLY_ALLOCATED", "BACKORDER"] } },
    select: { id: true, slaDueAt: true, priority: true },
    orderBy: [{ slaDueAt: "asc" }, { id: "asc" }],
    take: 500,
  });

  let fullyAllocated = 0;
  for (const order of waiting) {
    try {
      const result = await db.$transaction((tx) => allocateOrderTx(tx, order.id));
      if (result.open === 0) fullyAllocated++;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  return { orders: waiting.length, fullyAllocated };
}

// ── status ───────────────────────────────────────────────────────────────────

/**
 * Derive the status of an order that is still in the reservation/picking part of its life from the facts:
 *   everything picked ........................ PICKED
 *   pick tasks still open .................... PICKING
 *   everything reserved (nothing waiting) .... ALLOCATED
 *   something reserved or picked ............. PARTIALLY_ALLOCATED
 *   nothing reserved after an attempt ........ BACKORDER (PENDING while nobody has tried yet)
 */
export async function refreshOrderStatus(tx: Tx, orderId: string, options: { attempted?: boolean } = {}): Promise<string> {
  const order = await tx.salesOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: { status: true, lines: { select: { qtyOrdered: true, qtyCancelled: true, qtyAllocated: true, qtyPicked: true } } },
  });
  if (isLate(order.status)) return order.status;

  const need = order.lines.reduce((s, l) => s.add(lineNeed(l)), new Prisma.Decimal(0));
  const picked = order.lines.reduce((s, l) => s.add(l.qtyPicked), new Prisma.Decimal(0));
  const allocated = order.lines.reduce((s, l) => s.add(l.qtyAllocated), new Prisma.Decimal(0));
  const fullyPicked = order.lines.every((l) => l.qtyPicked.gte(lineNeed(l))) && need.gt(0);
  const openTasks = await tx.pickTask.count({ where: { salesOrderId: orderId, status: { in: ["PENDING", "ASSIGNED", "IN_PROGRESS"] } } });

  let status: "PENDING" | "ALLOCATED" | "PARTIALLY_ALLOCATED" | "BACKORDER" | "PICKING" | "PICKED";
  if (fullyPicked) status = "PICKED";
  else if (openTasks > 0) status = "PICKING";
  else if (order.lines.every((l) => l.qtyAllocated.gte(lineNeed(l))) && allocated.gt(0)) status = "ALLOCATED";
  else if (allocated.gt(0) || picked.gt(0)) status = "PARTIALLY_ALLOCATED";
  else status = options.attempted || order.status === "BACKORDER" ? "BACKORDER" : "PENDING";

  if (status !== order.status) await tx.salesOrder.update({ where: { id: orderId }, data: { status } });
  return status;
}

// ── cancel / short-close ─────────────────────────────────────────────────────

/** Cancel an order nothing has been picked for: reservations are released and open pick tasks withdrawn. */
export async function cancelOrder(actor: Actor, orderId: string, reason: string): Promise<void> {
  requireCan(actor, "outbound.manage");
  const why = reason.trim();
  if (!why || why.length > 500) throw new DomainError("orderReasonRequired");

  await getDb().$transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    requireWarehouse(actor, order.warehouseId);
    if (isLate(order.status) || order.status === "PICKED") throw new DomainError("invalidState");
    if (order.lines.some((l) => l.qtyPicked.gt(0))) throw new DomainError("orderHasPicked");

    await withdrawOpenPickTasks(tx, orderId);
    for (const line of [...order.lines].sort((a, b) => a.skuId.localeCompare(b.skuId))) await releaseAllocations(tx, { salesOrderLineId: line.id });

    await tx.salesOrder.update({ where: { id: orderId }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: why } });
    await enqueueEvent(tx, {
      aggregateType: "SalesOrder", aggregateId: orderId, eventType: "order.cancelled", dedupeKey: `order.cancelled:${orderId}`,
      warehouseId: order.warehouseId, correlationId: order.orderNumber, payload: { orderNumber: order.orderNumber, externalOrderId: order.externalOrderId, reason: why },
    });
    await auditAs(tx, actor, { action: "order.cancel", entityType: "SalesOrder", entityId: orderId, warehouseId: order.warehouseId, before: { status: order.status }, after: { status: "CANCELLED", reason: why } });
  });
}

/** Withdraw pick tasks nobody has completed (the reservations stay with the order lines). */
export async function withdrawOpenPickTasks(tx: Tx, orderId: string): Promise<void> {
  // Lock the open tasks first: a picker confirming one of them right now finishes (and commits) before we look again,
  // so a pick that has just happened is seen as a pick, never overwritten as "cancelled".
  await tx.$queryRaw`SELECT 1 FROM pick_tasks WHERE "salesOrderId" = ${orderId}::uuid AND status IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS') ORDER BY id FOR UPDATE`;
  if ((await tx.salesOrderLine.count({ where: { salesOrderId: orderId, qtyPicked: { gt: 0 } } })) > 0) throw new DomainError("orderHasPicked");
  const open = await tx.pickTask.findMany({ where: { salesOrderId: orderId, status: { in: ["PENDING", "ASSIGNED", "IN_PROGRESS"] } }, select: { id: true, waveId: true } });
  if (open.length === 0) return;
  await tx.pickTask.updateMany({ where: { id: { in: open.map((t) => t.id) }, status: { in: ["PENDING", "ASSIGNED", "IN_PROGRESS"] } }, data: { status: "CANCELLED", allocationId: null } });
  for (const waveId of new Set(open.map((t) => t.waveId).filter((w): w is string => !!w))) await settleWave(tx, waveId);
}

/** A wave is done when none of its tasks is still open. */
export async function settleWave(tx: Tx, waveId: string): Promise<void> {
  const wave = await tx.pickWave.findUnique({ where: { id: waveId }, select: { status: true } });
  if (!wave || wave.status === "CANCELLED" || wave.status === "COMPLETED" || wave.status === "OPEN") return;
  const open = await tx.pickTask.count({ where: { waveId, status: { in: ["PENDING", "ASSIGNED", "IN_PROGRESS"] } } });
  if (open === 0) await tx.pickWave.update({ where: { id: waveId }, data: { status: "COMPLETED", completedAt: new Date() } });
}

/**
 * Ship what was picked and give up the rest: the unpicked remainder is cancelled (and any reservation for it
 * released), so the order can move on to packing instead of waiting for stock that is not there.
 */
export async function closeOrderShort(actor: Actor, orderId: string): Promise<void> {
  requireCan(actor, "outbound.manage");
  await getDb().$transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    requireWarehouse(actor, order.warehouseId);
    if (isLate(order.status) || order.status === "PICKED") throw new DomainError("invalidState");
    await tx.$queryRaw`SELECT 1 FROM pick_tasks WHERE "salesOrderId" = ${orderId}::uuid AND status IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS') ORDER BY id FOR UPDATE`;
    const picked = await tx.salesOrderLine.count({ where: { salesOrderId: orderId, qtyPicked: { gt: 0 } } });
    if (picked === 0) throw new DomainError("orderNothingPicked");
    if ((await tx.pickTask.count({ where: { salesOrderId: orderId, status: { in: ["PENDING", "ASSIGNED", "IN_PROGRESS"] } } })) > 0) throw new DomainError("orderHasOpenPicks");

    const cancelled: { sku: string; qty: string }[] = [];
    for (const line of [...order.lines].sort((a, b) => a.skuId.localeCompare(b.skuId))) {
      await releaseAllocations(tx, { salesOrderLineId: line.id });
      const fresh = await tx.salesOrderLine.findUniqueOrThrow({ where: { id: line.id } });
      const remaining = lineNeed(fresh).sub(fresh.qtyPicked);
      if (remaining.gt(0)) {
        await tx.salesOrderLine.update({ where: { id: line.id }, data: { qtyCancelled: { increment: remaining } } });
        cancelled.push({ sku: line.sku.code, qty: remaining.toString() });
      }
    }
    await refreshOrderStatus(tx, orderId);
    await enqueueEvent(tx, {
      aggregateType: "SalesOrder", aggregateId: orderId, eventType: "order.short_closed", dedupeKey: `order.short_closed:${orderId}`,
      warehouseId: order.warehouseId, correlationId: order.orderNumber, payload: { orderNumber: order.orderNumber, cancelled },
    });
    await auditAs(tx, actor, { action: "order.close_short", entityType: "SalesOrder", entityId: orderId, warehouseId: order.warehouseId, after: { cancelled } });
  });
}
