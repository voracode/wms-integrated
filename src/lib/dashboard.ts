import "server-only";

import type { OrderPriority, SalesOrderStatus } from "@/generated/prisma/client";

import { getDb } from "./db";
import { DEFAULT_SLA_AT_RISK_MS, todayInDili } from "./datetime";

export const OPEN_ORDER_STATUSES: SalesOrderStatus[] = [
  "PENDING", "ALLOCATED", "PARTIALLY_ALLOCATED", "BACKORDER", "PICKING", "PICKED", "PACKING", "PACKED",
];

/** Batches expiring within this many days (or already expired with stock) are flagged. */
export const EXPIRY_HORIZON_DAYS = 30;

/** Which blocks the caller may see — decided by RBAC before any query runs. */
export interface DashboardAccess {
  stockValue: boolean;
  orders: boolean;
  inbound: boolean;
  expiry: boolean;
  approvals: { counts: boolean; transfers: boolean; requisitions: boolean; returns: boolean };
}

export interface UrgentOrder {
  id: string;
  orderNumber: string;
  status: SalesOrderStatus;
  priority: OrderPriority;
  slaDueAt: Date;
  customerName: string;
  channelName: string;
  lineCount: number;
}

export interface ExpiringBatch {
  batchId: string;
  batchNo: string;
  skuCode: string;
  skuName: string;
  expiryDate: Date;
  quantity: number;
}

export interface DashboardData {
  stock: { unitsAvailable: number; unitsReserved: number; value: string | null };
  orders: { open: number; breached: number; atRisk: number; urgent: UrgentOrder[] } | null;
  inbound: { openPurchaseOrders: number; awaitingQc: number; putawayPending: number } | null;
  expiry: { count: number; items: ExpiringBatch[] } | null;
  approvals: { counts: number; transfers: number; requisitions: number; returns: number } | null;
}

export async function getDashboardData(
  warehouseIds: string[],
  access: DashboardAccess,
  now: Date = new Date(),
): Promise<DashboardData> {
  const db = getDb();
  const inScope = { in: warehouseIds };
  const none = Promise.resolve(null);

  const [stockSum, valuationSum] = await Promise.all([
    db.stockBalance.aggregate({
      where: { warehouseId: inScope, status: "AVAILABLE" },
      _sum: { qtyOnHand: true, qtyAllocated: true },
    }),
    access.stockValue
      ? db.inventoryValuation.aggregate({ where: { warehouseId: inScope }, _sum: { totalValue: true } })
      : none,
  ]);

  const orders = access.orders ? await loadOrders(warehouseIds, now) : null;
  const inbound = access.inbound
    ? await Promise.all([
        db.purchaseOrder.count({ where: { warehouseId: inScope, status: { in: ["EXPECTED", "PARTIALLY_RECEIVED"] } } }),
        db.goodsReceipt.count({ where: { warehouseId: inScope, status: "QC_PENDING" } }),
        db.putawayTask.count({ where: { warehouseId: inScope, status: { in: ["PENDING", "IN_PROGRESS"] } } }),
      ]).then(([openPurchaseOrders, awaitingQc, putawayPending]) => ({ openPurchaseOrders, awaitingQc, putawayPending }))
    : null;

  const a = access.approvals;
  const approvals =
    a.counts || a.transfers || a.requisitions || a.returns
      ? await Promise.all([
          a.counts ? db.stockCount.count({ where: { warehouseId: inScope, status: "PENDING_APPROVAL" } }) : 0,
          a.transfers
            ? db.stockTransfer.count({
                where: { status: "REQUESTED", OR: [{ fromWarehouseId: inScope }, { toWarehouseId: inScope }] },
              })
            : 0,
          a.requisitions
            ? db.purchaseRequisition.count({ where: { warehouseId: inScope, status: { in: ["DRAFT", "PENDING_APPROVAL"] } } })
            : 0,
          a.returns ? db.rma.count({ where: { warehouseId: inScope, status: "RMA_PENDING" } }) : 0,
        ]).then(([counts, transfers, requisitions, returns]) => ({ counts, transfers, requisitions, returns }))
      : null;

  return {
    stock: {
      unitsAvailable: stockSum._sum.qtyOnHand?.toNumber() ?? 0,
      unitsReserved: stockSum._sum.qtyAllocated?.toNumber() ?? 0,
      value: valuationSum ? (valuationSum._sum.totalValue?.toFixed(2) ?? "0.00") : null,
    },
    orders,
    inbound,
    expiry: access.expiry ? await loadExpiry(warehouseIds, now) : null,
    approvals,
  };
}

async function loadOrders(warehouseIds: string[], now: Date): Promise<NonNullable<DashboardData["orders"]>> {
  const db = getDb();
  const open = { warehouseId: { in: warehouseIds }, status: { in: OPEN_ORDER_STATUSES } };

  const [count, breached, atRisk, urgent] = await Promise.all([
    db.salesOrder.count({ where: open }),
    db.salesOrder.count({ where: { ...open, slaDueAt: { lt: now } } }),
    db.salesOrder.count({
      where: { ...open, slaDueAt: { gte: now, lte: new Date(now.getTime() + DEFAULT_SLA_AT_RISK_MS) } },
    }),
    db.salesOrder.findMany({
      where: open,
      orderBy: { slaDueAt: "asc" },
      take: 6,
      select: {
        id: true, orderNumber: true, status: true, priority: true, slaDueAt: true, customerName: true,
        salesChannel: { select: { name: true } },
        _count: { select: { lines: true } },
      },
    }),
  ]);

  return {
    open: count,
    breached,
    atRisk,
    urgent: urgent.map((o) => ({
      id: o.id, orderNumber: o.orderNumber, status: o.status, priority: o.priority, slaDueAt: o.slaDueAt,
      customerName: o.customerName, channelName: o.salesChannel.name, lineCount: o._count.lines,
    })),
  };
}

async function loadExpiry(warehouseIds: string[], now: Date): Promise<NonNullable<DashboardData["expiry"]>> {
  const db = getDb();
  const horizon = new Date(todayInDili(now).getTime() + EXPIRY_HORIZON_DAYS * 86_400_000);
  const where = {
    expiryDate: { lte: horizon },
    stockBalances: { some: { warehouseId: { in: warehouseIds }, qtyOnHand: { gt: 0 } } },
  };

  const [count, batches] = await Promise.all([
    db.batch.count({ where }),
    db.batch.findMany({
      where,
      orderBy: { expiryDate: "asc" },
      take: 6,
      select: { id: true, batchNo: true, expiryDate: true, sku: { select: { code: true, name: true } } },
    }),
  ]);

  const quantities = await db.stockBalance.groupBy({
    by: ["batchId"],
    where: { batchId: { in: batches.map((b) => b.id) }, warehouseId: { in: warehouseIds } },
    _sum: { qtyOnHand: true },
  });
  const quantityOf = new Map(quantities.map((q) => [q.batchId, q._sum.qtyOnHand?.toNumber() ?? 0]));

  return {
    count,
    items: batches.flatMap((b) =>
      b.expiryDate
        ? [{
            batchId: b.id, batchNo: b.batchNo, skuCode: b.sku.code, skuName: b.sku.name,
            expiryDate: b.expiryDate, quantity: quantityOf.get(b.id) ?? 0,
          }]
        : [],
    ),
  };
}
