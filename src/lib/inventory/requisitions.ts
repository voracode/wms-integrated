import { Prisma } from "@/generated/prisma/client";

import { getDb, type Db, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";

/**
 * Purchase requisitions: what the warehouse should reorder, and the hand-over to the ERP.
 *
 *   DRAFT ──approve──▶ APPROVED ──(the ERP confirms through the API with its own reference)──▶ SENT_TO_ERP
 *     │  └──reject / cancel──▶ REJECTED / CANCELLED
 *
 *  • drafting: every SKU whose position (sellable now + already on order) is at or below its reorder point and that is
 *    not already on an open requisition gets a line, grouped into one requisition per preferred supplier. It is safe
 *    to run any number of times (an hourly job and a button): a SKU is never requisitioned twice.
 *  • approving a requisition announces it (`requisition.approved`, to the webhooks) and makes it readable through
 *    GET /api/v1/requisitions for the ERP; the ERP answers with POST /api/v1/requisitions/{pr}/ack.
 */

const OPEN_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "SENT_TO_ERP"] as const;

export interface Suggestion {
  skuId: string;
  supplierId: string | null;
  qtyAvailable: Prisma.Decimal;
  qtyOnOrder: Prisma.Decimal;
  reorderPoint: Prisma.Decimal;
  qtySuggested: Prisma.Decimal;
  unitCost: Prisma.Decimal;
}

/** What needs reordering in one warehouse right now, excluding SKUs already covered by an open requisition. */
export async function reorderSuggestions(db: Db | Tx, warehouseId: string): Promise<Suggestion[]> {
  const settings = await db.skuWarehouseSetting.findMany({
    where: { warehouseId, isStocked: true, reorderPoint: { gt: 0 }, sku: { status: "ACTIVE" } },
    include: { sku: { select: { id: true, standardCost: true, suppliers: { where: { isPreferred: true, supplier: { isActive: true } }, take: 1, select: { supplierId: true, unitCost: true, minOrderQty: true } } } } },
  });
  if (settings.length === 0) return [];
  const skuIds = settings.map((s) => s.skuId);

  const stock = await db.stockBalance.groupBy({ by: ["skuId"], where: { warehouseId, status: "AVAILABLE", skuId: { in: skuIds } }, _sum: { qtyOnHand: true, qtyAllocated: true } });
  const onOrder = await db.purchaseOrderLine.findMany({
    where: { skuId: { in: skuIds }, purchaseOrder: { warehouseId, status: { in: ["EXPECTED", "PARTIALLY_RECEIVED"] } } },
    select: { skuId: true, qtyOrdered: true, qtyReceived: true, qtyCancelled: true },
  });
  const covered = new Set(
    (await db.purchaseRequisitionLine.findMany({ where: { skuId: { in: skuIds }, requisition: { warehouseId, status: { in: [...OPEN_STATUSES] } } }, select: { skuId: true } })).map((l) => l.skuId),
  );
  const valuations = await db.inventoryValuation.findMany({ where: { warehouseId, skuId: { in: skuIds } }, select: { skuId: true, avgUnitCost: true } });

  const available = new Map(stock.map((s) => [s.skuId, (s._sum.qtyOnHand ?? new Prisma.Decimal(0)).sub(s._sum.qtyAllocated ?? 0)]));
  const incoming = new Map<string, Prisma.Decimal>();
  for (const line of onOrder) incoming.set(line.skuId, (incoming.get(line.skuId) ?? new Prisma.Decimal(0)).add(Prisma.Decimal.max(0, line.qtyOrdered.sub(line.qtyReceived).sub(line.qtyCancelled))));
  const average = new Map(valuations.map((v) => [v.skuId, v.avgUnitCost]));

  const result: Suggestion[] = [];
  for (const setting of settings) {
    if (covered.has(setting.skuId)) continue;
    const have = Prisma.Decimal.max(0, available.get(setting.skuId) ?? 0);
    const coming = incoming.get(setting.skuId) ?? new Prisma.Decimal(0);
    const position = have.add(coming);
    if (position.gt(setting.reorderPoint)) continue;

    const supplier = setting.sku.suppliers[0];
    // Up to the maximum when there is one, never less than the standard order quantity or the supplier's minimum.
    const upTo = setting.maxStock ? setting.maxStock.sub(position) : new Prisma.Decimal(0);
    const quantity = Prisma.Decimal.max(setting.reorderQty, upTo, supplier?.minOrderQty ?? 0);
    if (quantity.lte(0)) continue;
    const cost = supplier && supplier.unitCost.gt(0) ? supplier.unitCost : (average.get(setting.skuId)?.gt(0) ? average.get(setting.skuId)! : setting.sku.standardCost);
    result.push({ skuId: setting.skuId, supplierId: supplier?.supplierId ?? null, qtyAvailable: have, qtyOnOrder: coming, reorderPoint: setting.reorderPoint, qtySuggested: quantity, unitCost: cost });
  }
  return result;
}

/**
 * Create DRAFT requisitions for everything that needs reordering in a warehouse (one per supplier). Needs no user: the
 * hourly worker job calls it with `actor = null`; a person pressing the button passes themselves.
 */
export async function draftRequisitions(warehouseId: string, actor: Actor | null): Promise<{ requisitions: number; lines: number }> {
  if (actor) {
    requireCan(actor, "inventory.replenishment.approve");
    requireWarehouse(actor, warehouseId);
  }
  return getDb().$transaction(async (tx) => {
    const warehouse = await tx.warehouse.findFirst({ where: { id: warehouseId, isActive: true }, select: { id: true, code: true } });
    if (!warehouse) throw new DomainError("warehouseRequired");
    // One drafter per warehouse at a time: two runs (button + hourly job) can never both requisition the same SKU.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"requisitions:" + warehouse.id}, 0))`;

    const suggestions = await reorderSuggestions(tx, warehouse.id);
    if (suggestions.length === 0) return { requisitions: 0, lines: 0 };

    const groups = new Map<string, Suggestion[]>();
    for (const s of suggestions) groups.set(s.supplierId ?? "none", [...(groups.get(s.supplierId ?? "none") ?? []), s]);

    const now = new Date();
    for (const [key, lines] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const pr = await tx.purchaseRequisition.create({
        data: {
          prNumber: await nextNumber(tx, "PR", warehouse.code, now), warehouseId: warehouse.id, supplierId: key === "none" ? null : key, status: "DRAFT", trigger: "REORDER_POINT",
          createdById: actor?.id ?? null,
          lines: {
            create: lines.sort((a, b) => a.skuId.localeCompare(b.skuId)).map((l, i) => ({
              lineNo: i + 1, skuId: l.skuId, qtyAvailable: l.qtyAvailable, qtyOnOrder: l.qtyOnOrder, reorderPoint: l.reorderPoint, qtySuggested: l.qtySuggested, estimatedUnitCost: l.unitCost,
            })),
          },
        },
        select: { id: true, prNumber: true },
      });
      if (actor) await auditAs(tx, actor, { action: "requisition.draft", entityType: "PurchaseRequisition", entityId: pr.id, warehouseId: warehouse.id, after: { prNumber: pr.prNumber, lines: lines.length } });
    }
    return { requisitions: groups.size, lines: suggestions.length };
  });
}

async function lockRequisition(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM purchase_requisitions WHERE id = ${id}::uuid FOR UPDATE`;
  const pr = await tx.purchaseRequisition.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true } } } }, warehouse: { select: { code: true } }, supplier: { select: { code: true } } } });
  if (!pr) throw new DomainError("notFound");
  return pr;
}

/** Approve a draft: quantities default to what was suggested (override per line id), and the ERP is told. */
export async function approveRequisition(actor: Actor, id: string, quantities: Record<string, number> = {}): Promise<void> {
  requireCan(actor, "inventory.replenishment.approve");
  await getDb().$transaction(async (tx) => {
    const pr = await lockRequisition(tx, id);
    requireWarehouse(actor, pr.warehouseId);
    if (pr.status !== "DRAFT" && pr.status !== "PENDING_APPROVAL") throw new DomainError("invalidState");

    for (const line of pr.lines) {
      const wanted = quantities[line.id];
      const approved = wanted === undefined ? line.qtySuggested : new Prisma.Decimal(wanted);
      if (approved.lt(0) || approved.gt(1_000_000_000) || approved.decimalPlaces() > 3) throw new DomainError("invalidQuantity");
      await tx.purchaseRequisitionLine.update({ where: { id: line.id }, data: { qtyApproved: approved } });
    }
    const approvedLines = pr.lines.map((l) => ({ sku: l.sku.code, qty: (quantities[l.id] === undefined ? l.qtySuggested : new Prisma.Decimal(quantities[l.id]!)), cost: l.estimatedUnitCost }));
    if (!approvedLines.some((l) => l.qty.gt(0))) throw new DomainError("requisitionNothingApproved");

    const now = new Date();
    await tx.purchaseRequisition.update({ where: { id }, data: { status: "APPROVED", approvedAt: now, approvedById: actor.id } });
    await enqueueEvent(tx, {
      aggregateType: "PurchaseRequisition", aggregateId: id, eventType: "requisition.approved", dedupeKey: `requisition.approved:${id}`,
      warehouseId: pr.warehouseId, correlationId: pr.prNumber,
      payload: {
        prNumber: pr.prNumber, warehouse: pr.warehouse.code, supplier: pr.supplier?.code ?? null, approvedAt: now.toISOString(),
        lines: approvedLines.filter((l) => l.qty.gt(0)).map((l) => ({ sku: l.sku, qty: l.qty.toString(), estimatedUnitCost: l.cost.toString() })),
      },
    });
    await auditAs(tx, actor, { action: "requisition.approve", entityType: "PurchaseRequisition", entityId: id, warehouseId: pr.warehouseId, before: { status: pr.status }, after: { status: "APPROVED", prNumber: pr.prNumber } });
  });
}

async function close(actor: Actor, id: string, to: "REJECTED" | "CANCELLED", notes: string | null): Promise<void> {
  requireCan(actor, "inventory.replenishment.approve");
  await getDb().$transaction(async (tx) => {
    const pr = await lockRequisition(tx, id);
    requireWarehouse(actor, pr.warehouseId);
    if (pr.status !== "DRAFT" && pr.status !== "PENDING_APPROVAL") throw new DomainError("invalidState");
    await tx.purchaseRequisition.update({ where: { id }, data: { status: to, notes: notes ? `${pr.notes ? `${pr.notes}\n` : ""}${notes}`.slice(0, 1000) : pr.notes } });
    await auditAs(tx, actor, { action: `requisition.${to.toLowerCase()}`, entityType: "PurchaseRequisition", entityId: id, warehouseId: pr.warehouseId, before: { status: pr.status }, after: { status: to, notes } });
  });
}

export const rejectRequisition = (actor: Actor, id: string, reason: string) => {
  const why = reason.trim();
  if (!why || why.length > 500) return Promise.reject(new DomainError("requisitionReasonRequired"));
  return close(actor, id, "REJECTED", why);
};
export const cancelRequisition = (actor: Actor, id: string) => close(actor, id, "CANCELLED", null);
