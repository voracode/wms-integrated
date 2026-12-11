import type { DocumentSource, PurchaseOrderStatus } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import { todayInDili } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { nextNumber } from "../numbering";
import { isValidQuantity } from "../quantity";

const OPEN_FOR_RECEIVING: PurchaseOrderStatus[] = ["EXPECTED", "PARTIALLY_RECEIVED"];

export interface PurchaseOrderLineInput {
  skuId: string;
  qty: number;
  unitCost: string;
}

export interface CreatePurchaseOrderInput {
  supplierId: string;
  warehouseId: string;
  expectedDate: Date | null;
  notes: string | null;
  lines: PurchaseOrderLineInput[];
  /** true = create as EXPECTED (released to the dock); false = DRAFT. */
  release: boolean;
  /** Where the order came from and its id there (ERP orders: one PO per external id). */
  source?: DocumentSource;
  externalId?: string | null;
}

export async function createPurchaseOrder(actor: Actor, input: CreatePurchaseOrderInput): Promise<{ id: string; poNumber: string }> {
  requireCan(actor, "inbound.po.manage");
  requireWarehouse(actor, input.warehouseId);
  if (input.lines.length === 0) throw new DomainError("poNeedsLines");
  if (new Set(input.lines.map((l) => l.skuId)).size !== input.lines.length) throw new DomainError("poDuplicateSku");
  if (input.lines.some((l) => !isValidQuantity(l.qty) || !/^\d{1,10}(\.\d{1,4})?$/.test(String(l.unitCost)))) {
    throw new DomainError("poLineInvalid");
  }

  return getDb().$transaction(async (tx) => {
    // Sequential on purpose: one transaction = one connection, which runs one query at a time.
    const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { id: true, code: true, businessUnitId: true } });
    const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, isActive: true }, select: { id: true, businessUnitId: true } });
    const skus = await tx.sku.findMany({ where: { id: { in: input.lines.map((l) => l.skuId) }, status: "ACTIVE" }, select: { id: true, businessUnitId: true } });
    if (!warehouse) throw new DomainError("warehouseRequired");
    if (!supplier) throw new DomainError("invalidSupplier");
    if (skus.length !== input.lines.length) throw new DomainError("poInactiveSku");
    // A unit buys for its own warehouse, from its own suppliers, its own SKUs.
    if (supplier.businessUnitId !== warehouse.businessUnitId || skus.some((s) => s.businessUnitId !== warehouse.businessUnitId)) {
      throw new DomainError("businessUnitMismatch");
    }

    const total = input.lines.reduce((sum, l) => sum.add(new Prisma.Decimal(l.unitCost).mul(l.qty)), new Prisma.Decimal(0));
    const now = new Date();
    const poNumber = await nextNumber(tx, "PO", warehouse.code, now);

    if (input.externalId) {
      const known = await tx.purchaseOrder.findFirst({ where: { source: input.source ?? "MANUAL", externalId: input.externalId }, select: { poNumber: true } });
      if (known) throw new DomainError("poDuplicate", { number: known.poNumber });
    }
    const po = await tx.purchaseOrder.create({
      data: {
        poNumber,
        supplierId: supplier.id,
        warehouseId: warehouse.id,
        status: input.release ? "EXPECTED" : "DRAFT",
        source: input.source ?? "MANUAL",
        externalId: input.externalId ?? null,
        // The business day in Dili, not in UTC: between 00:00 and 09:00 local time UTC is still "yesterday".
        orderDate: todayInDili(now),
        expectedDate: input.expectedDate,
        totalAmount: total.toDecimalPlaces(2),
        notes: input.notes,
        createdById: actor.id,
        lines: {
          create: input.lines.map((line, i) => ({
            lineNo: i + 1,
            skuId: line.skuId,
            qtyOrdered: new Prisma.Decimal(line.qty),
            unitCost: new Prisma.Decimal(line.unitCost),
          })),
        },
      },
      select: { id: true },
    });

    await auditAs(tx, actor, {
      action: "po.create",
      entityType: "PurchaseOrder",
      entityId: po.id,
      warehouseId: warehouse.id,
      after: { poNumber, status: input.release ? "EXPECTED" : "DRAFT", lines: input.lines.length, total: total.toFixed(2) },
    });
    return { id: po.id, poNumber };
  });
}

/**
 * Load a PO for a status change and lock its row. Starting a receipt takes the same lock, so "cancel/close
 * this order" and "open a receipt for it" are strictly ordered: whichever comes second sees the other's result.
 */
async function loadPo(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
  const po = await tx.purchaseOrder.findUnique({ where: { id }, select: { id: true, poNumber: true, status: true, warehouseId: true } });
  if (!po) throw new DomainError("notFound");
  return po;
}

/** Compare-and-set a status transition; zero rows changed means someone else got there first. */
async function transition(tx: Tx, id: string, from: PurchaseOrderStatus[], to: PurchaseOrderStatus): Promise<void> {
  const changed = await tx.purchaseOrder.updateMany({ where: { id, status: { in: from } }, data: { status: to } });
  if (changed.count === 0) throw new DomainError("invalidState");
}

export async function releasePurchaseOrder(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inbound.po.manage");
  await getDb().$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    requireWarehouse(actor, po.warehouseId);
    await transition(tx, id, ["DRAFT"], "EXPECTED");
    await auditAs(tx, actor, { action: "po.release", entityType: "PurchaseOrder", entityId: id, warehouseId: po.warehouseId, before: { status: po.status }, after: { status: "EXPECTED" } });
  });
}

export async function cancelPurchaseOrder(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inbound.po.manage");
  await getDb().$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    requireWarehouse(actor, po.warehouseId);
    // Once goods have been counted against it, the order can only be closed, not cancelled.
    const receipts = await tx.goodsReceipt.count({ where: { purchaseOrderId: id, status: { not: "CANCELLED" } } });
    if (receipts > 0) throw new DomainError("poHasReceipts");
    await transition(tx, id, ["DRAFT", "EXPECTED"], "CANCELLED");
    await auditAs(tx, actor, { action: "po.cancel", entityType: "PurchaseOrder", entityId: id, warehouseId: po.warehouseId, before: { status: po.status }, after: { status: "CANCELLED" } });
  });
}

/** Short-close: stop expecting the remainder of a partly received order. */
export async function closePurchaseOrder(actor: Actor, id: string): Promise<void> {
  requireCan(actor, "inbound.po.manage");
  await getDb().$transaction(async (tx) => {
    const po = await loadPo(tx, id);
    requireWarehouse(actor, po.warehouseId);
    const open = await tx.goodsReceipt.count({ where: { purchaseOrderId: id, status: { in: ["RECEIVING", "QC_PENDING", "PUTAWAY_PENDING"] } } });
    if (open > 0) throw new DomainError("poHasOpenReceipts");
    await transition(tx, id, ["PARTIALLY_RECEIVED"], "CLOSED");
    await auditAs(tx, actor, { action: "po.close", entityType: "PurchaseOrder", entityId: id, warehouseId: po.warehouseId, before: { status: po.status }, after: { status: "CLOSED" } });
  });
}

/**
 * Derive RECEIVED / PARTIALLY_RECEIVED from the lines after a receipt is posted.
 * Called inside the receiving transaction.
 */
export async function recomputePurchaseOrderStatus(tx: Tx, purchaseOrderId: string): Promise<PurchaseOrderStatus> {
  const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId }, include: { lines: true } });
  if (!OPEN_FOR_RECEIVING.includes(po.status)) return po.status;

  const anyReceived = po.lines.some((l) => l.qtyReceived.gt(0));
  const allDone = po.lines.every((l) => l.qtyReceived.gte(l.qtyOrdered.sub(l.qtyCancelled)));
  const status: PurchaseOrderStatus = allDone ? "RECEIVED" : anyReceived ? "PARTIALLY_RECEIVED" : po.status;
  if (status !== po.status) await tx.purchaseOrder.update({ where: { id: po.id }, data: { status } });
  return status;
}
