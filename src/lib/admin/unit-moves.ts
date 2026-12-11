import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

/**
 * Moving master data to another business unit (step 4 of the migration in the concept: everything started in Vorakai).
 *
 *   warehouse  moves with the SKUs that have live stock in it; those SKUs may hold stock nowhere else
 *   SKU        moves only when it has no live stock anywhere (stock moves with its warehouse, or by inter-unit transfer)
 *   supplier   moves when nothing open uses it
 *
 * Every move is planned first (what would move, what links are dropped, what blocks it) and the same plan is applied in
 * one transaction. A brand comes along by name (the target unit's brand with the same code, created when missing);
 * supplier links and channel listings, which belong to the old unit, are dropped. History (ledger, journals, closed
 * documents) stays as it happened. The database rechecks the result at commit (wms_recheck_unit_move).
 */

export type MoveKind = "warehouse" | "sku" | "supplier";

export type MoveBlocker =
  | { code: "sameUnit" }
  | { code: "targetInactive" }
  | { code: "openDocuments"; count: number }
  | { code: "skuStockedElsewhere"; sku: string; warehouse: string }
  | { code: "skuHasStock"; warehouses: string }
  | { code: "codeTaken"; sku: string }
  | { code: "barcodeTaken"; barcode: string }
  | { code: "categoryOfOtherUnit"; sku: string; category: string };

export interface MovePlan {
  kind: MoveKind;
  id: string;
  label: string;
  fromUnit: { id: string; code: string };
  toUnit: { id: string; code: string };
  /** SKUs that change unit (for a warehouse: the ones stored in it). */
  skus: { id: string; code: string; name: string }[];
  brandsCreated: string[];
  supplierLinksDropped: number;
  listingsDropped: number;
  settingsDropped: number;
  /** Users assigned to the warehouse who are given access to the target unit so they keep working there. */
  usersGranted: string[];
  blockers: MoveBlocker[];
}

const OPEN = {
  po: ["DRAFT", "EXPECTED", "PARTIALLY_RECEIVED"] as const,
  grn: ["RECEIVING", "QC_PENDING", "QC_COMPLETED", "PUTAWAY_PENDING"] as const,
  so: ["PENDING", "ALLOCATED", "PARTIALLY_ALLOCATED", "BACKORDER", "PICKING", "PICKED", "PACKING", "PACKED"] as const,
  transfer: ["DRAFT", "REQUESTED", "APPROVED", "IN_TRANSIT", "PARTIALLY_RECEIVED"] as const,
  count: ["DRAFT", "IN_PROGRESS", "PENDING_APPROVAL"] as const,
  requisition: ["DRAFT", "PENDING_APPROVAL", "APPROVED"] as const,
  rma: ["RMA_PENDING", "AUTHORIZED", "IN_TRANSIT", "RECEIVED", "INSPECTED"] as const,
  wave: ["OPEN", "RELEASED", "IN_PROGRESS"] as const,
};

/** One query after another: a transaction has one connection, and pg refuses overlapping queries on it. */
async function inTurn(queries: (() => Promise<number>)[]): Promise<number> {
  let total = 0;
  for (const query of queries) total += await query();
  return total;
}

function requireGroupAdmin(actor: Actor): void {
  requireCan(actor, "settings.manage");
  if (!(actor.allBusinessUnits ?? actor.allWarehouses)) throw new DomainError("forbidden");
}

/** Documents still in progress in a warehouse: a move waits until they are finished or cancelled. */
async function openInWarehouse(tx: Tx, warehouseId: string): Promise<number> {
  return inTurn([
    () => tx.purchaseOrder.count({ where: { warehouseId, status: { in: [...OPEN.po] } } }),
    () => tx.goodsReceipt.count({ where: { warehouseId, status: { in: [...OPEN.grn] } } }),
    () => tx.salesOrder.count({ where: { warehouseId, status: { in: [...OPEN.so] } } }),
    () => tx.stockTransfer.count({ where: { OR: [{ fromWarehouseId: warehouseId }, { toWarehouseId: warehouseId }], status: { in: [...OPEN.transfer] } } }),
    // A claim still to be decided books into the units of its transfer: the warehouse may not change unit under it.
    () => tx.transferClaim.count({ where: { status: "OPEN", transfer: { OR: [{ fromWarehouseId: warehouseId }, { toWarehouseId: warehouseId }] } } }),
    () => tx.stockCount.count({ where: { warehouseId, status: { in: [...OPEN.count] } } }),
    () => tx.purchaseRequisition.count({ where: { warehouseId, status: { in: [...OPEN.requisition] } } }),
    () => tx.rma.count({ where: { warehouseId, status: { in: [...OPEN.rma] } } }),
    () => tx.pickWave.count({ where: { warehouseId, status: { in: [...OPEN.wave] } } }),
    () => tx.dispatchManifest.count({ where: { warehouseId, status: "OPEN" } }),
  ]);
}

/** Open documents with a line for one of these SKUs. */
async function openForSkus(tx: Tx, skuIds: string[]): Promise<number> {
  const skuId = { in: skuIds };
  return inTurn([
    () => tx.purchaseOrderLine.count({ where: { skuId, purchaseOrder: { status: { in: [...OPEN.po] } } } }),
    () => tx.goodsReceiptLine.count({ where: { skuId, goodsReceipt: { status: { in: [...OPEN.grn] } } } }),
    () => tx.salesOrderLine.count({ where: { skuId, salesOrder: { status: { in: [...OPEN.so] } } } }),
    () => tx.stockTransferLine.count({ where: { OR: [{ skuId }, { toSkuId: skuId }], transfer: { status: { in: [...OPEN.transfer] } } } }),
    () => tx.stockCountLine.count({ where: { skuId, stockCount: { status: { in: [...OPEN.count] } } } }),
    () => tx.purchaseRequisitionLine.count({ where: { skuId, requisition: { status: { in: [...OPEN.requisition] } } } }),
    () => tx.rmaLine.count({ where: { skuId, rma: { status: { in: [...OPEN.rma] } } } }),
  ]);
}

/**
 * Where SKUs have live stock: stock on hand, unconsumed cost layers, active allocations, serials in stock, open putaway
 * or pick tasks (the same notion as the database's own move check).
 */
async function liveStock(tx: Tx, filter: { warehouseId?: string; skuIds?: string[] }): Promise<{ skuId: string; warehouseId: string }[]> {
  const w = filter.warehouseId ?? null;
  const s = filter.skuIds ?? null;
  return tx.$queryRaw<{ skuId: string; warehouseId: string }[]>`
    SELECT DISTINCT "skuId"::text AS "skuId", "warehouseId"::text AS "warehouseId" FROM (
      SELECT "skuId", "warehouseId" FROM "stock_balances" WHERE "qtyOnHand" <> 0
      UNION ALL SELECT "skuId", "warehouseId" FROM "cost_layers" WHERE "qtyRemaining" > 0
      UNION ALL SELECT "skuId", "warehouseId" FROM "stock_allocations" WHERE "status" = 'ACTIVE'
      UNION ALL SELECT "skuId", "warehouseId" FROM "serial_numbers" WHERE "status" IN ('IN_STOCK', 'ALLOCATED', 'QUARANTINE') AND "warehouseId" IS NOT NULL
      UNION ALL SELECT "skuId", "warehouseId" FROM "putaway_tasks" WHERE "status" NOT IN ('COMPLETED', 'CANCELLED')
      UNION ALL SELECT "skuId", "warehouseId" FROM "pick_tasks" WHERE "status" NOT IN ('COMPLETED', 'SHORT_PICKED', 'CANCELLED')
    ) live
    WHERE (${w}::uuid IS NULL OR "warehouseId" = ${w}::uuid)
      AND (${s}::uuid[] IS NULL OR "skuId" = ANY(${s}::uuid[]))`;
}

async function loadUnits(tx: Tx, fromUnitId: string, toUnitId: string) {
  const fromUnit = await tx.businessUnit.findUniqueOrThrow({ where: { id: fromUnitId }, select: { id: true, code: true } });
  const toUnit = await tx.businessUnit.findUnique({ where: { id: toUnitId }, select: { id: true, code: true, isActive: true } });
  if (!toUnit) throw new DomainError("notFound");
  return { fromUnit, toUnit };
}

function emptyPlan(kind: MoveKind, id: string, label: string, fromUnit: { id: string; code: string }, toUnit: { id: string; code: string; isActive: boolean }): MovePlan {
  const blockers: MoveBlocker[] = [];
  if (fromUnit.id === toUnit.id) blockers.push({ code: "sameUnit" });
  if (!toUnit.isActive) blockers.push({ code: "targetInactive" });
  return {
    kind, id, label, fromUnit, toUnit: { id: toUnit.id, code: toUnit.code }, skus: [], brandsCreated: [],
    supplierLinksDropped: 0, listingsDropped: 0, settingsDropped: 0, usersGranted: [], blockers,
  };
}

/** What moving these SKUs to the target unit means for their own data; fills the plan in. */
async function planSkus(tx: Tx, plan: MovePlan, skuIds: string[], keepSettingsIn: string | null): Promise<void> {
  if (skuIds.length === 0) return;
  const skus = await tx.sku.findMany({
    where: { id: { in: skuIds } },
    orderBy: { code: "asc" },
    select: {
      id: true, code: true, name: true,
      brandRef: { select: { code: true, name: true } },
      category: { select: { code: true, businessUnitId: true } },
      barcodes: { select: { barcode: true } },
    },
  });
  plan.skus = skus.map(({ id, code, name }) => ({ id, code, name }));
  const target = plan.toUnit.id;

  const taken = await tx.sku.findMany({ where: { businessUnitId: target, code: { in: skus.map((s) => s.code) }, id: { notIn: skuIds } }, select: { code: true } });
  for (const t of taken) plan.blockers.push({ code: "codeTaken", sku: t.code });
  const barcodes = skus.flatMap((s) => s.barcodes.map((b) => b.barcode));
  if (barcodes.length > 0) {
    const clash = await tx.skuBarcode.findMany({ where: { businessUnitId: target, barcode: { in: barcodes }, skuId: { notIn: skuIds } }, select: { barcode: true } });
    for (const c of clash) plan.blockers.push({ code: "barcodeTaken", barcode: c.barcode });
  }
  for (const sku of skus) {
    if (sku.category.businessUnitId && sku.category.businessUnitId !== target) plan.blockers.push({ code: "categoryOfOtherUnit", sku: sku.code, category: sku.category.code });
  }
  const brandCodes = [...new Set(skus.flatMap((s) => (s.brandRef ? [s.brandRef.code] : [])))];
  const existing = await tx.brand.findMany({ where: { businessUnitId: target, code: { in: brandCodes } }, select: { code: true } });
  plan.brandsCreated = skus
    .flatMap((s) => (s.brandRef && !existing.some((e) => e.code === s.brandRef!.code) ? [s.brandRef.name] : []))
    .filter((name, i, all) => all.indexOf(name) === i);

  plan.supplierLinksDropped = await tx.skuSupplier.count({ where: { skuId: { in: skuIds } } });
  plan.listingsDropped = await tx.channelListing.count({ where: { skuId: { in: skuIds } } });
  plan.settingsDropped += await tx.skuWarehouseSetting.count({ where: { skuId: { in: skuIds }, ...(keepSettingsIn ? { warehouseId: { not: keepSettingsIn } } : {}) } });
}

/** Apply the SKU part of a plan: brand by name, drop the old unit's links, change the unit (barcodes follow by trigger). */
async function applySkus(tx: Tx, plan: MovePlan, keepSettingsIn: string | null): Promise<void> {
  const skuIds = plan.skus.map((s) => s.id);
  if (skuIds.length === 0) return;
  const target = plan.toUnit.id;
  await tx.skuSupplier.deleteMany({ where: { skuId: { in: skuIds } } });
  await tx.channelListing.deleteMany({ where: { skuId: { in: skuIds } } });
  await tx.skuWarehouseSetting.deleteMany({ where: { skuId: { in: skuIds }, ...(keepSettingsIn ? { warehouseId: { not: keepSettingsIn } } : {}) } });

  const skus = await tx.sku.findMany({ where: { id: { in: skuIds } }, select: { id: true, brandRef: { select: { code: true, name: true, logoUrl: true } } } });
  for (const sku of skus) {
    let brandId: string | null = null;
    if (sku.brandRef) {
      const brand = await tx.brand.upsert({
        where: { businessUnitId_code: { businessUnitId: target, code: sku.brandRef.code } },
        update: {},
        create: { businessUnitId: target, code: sku.brandRef.code, name: sku.brandRef.name, logoUrl: sku.brandRef.logoUrl },
        select: { id: true },
      });
      brandId = brand.id;
    }
    await tx.sku.update({ where: { id: sku.id }, data: { businessUnitId: target, brandId } });
  }
}

// ── warehouse ──────────────────────────────────────────────────────────────────────────────────────────────────

async function planWarehouse(tx: Tx, warehouseId: string, toUnitId: string): Promise<MovePlan> {
  const warehouse = await tx.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true, code: true, name: true, businessUnitId: true } });
  if (!warehouse) throw new DomainError("notFound");
  const { fromUnit, toUnit } = await loadUnits(tx, warehouse.businessUnitId, toUnitId);
  const plan = emptyPlan("warehouse", warehouse.id, `${warehouse.code} — ${warehouse.name}`, fromUnit, toUnit);

  const open = await openInWarehouse(tx, warehouseId);
  if (open > 0) plan.blockers.push({ code: "openDocuments", count: open });

  // The SKUs stored here move with the warehouse, and so may be stored nowhere else.
  const here = [...new Set((await liveStock(tx, { warehouseId })).map((r) => r.skuId))];
  if (here.length > 0) {
    const elsewhere = (await liveStock(tx, { skuIds: here })).filter((r) => r.warehouseId !== warehouseId);
    if (elsewhere.length > 0) {
      const skus = await tx.sku.findMany({ where: { id: { in: elsewhere.map((r) => r.skuId) } }, select: { id: true, code: true } });
      const warehouses = await tx.warehouse.findMany({ where: { id: { in: elsewhere.map((r) => r.warehouseId) } }, select: { id: true, code: true } });
      for (const row of elsewhere) {
        plan.blockers.push({ code: "skuStockedElsewhere", sku: skus.find((s) => s.id === row.skuId)!.code, warehouse: warehouses.find((w) => w.id === row.warehouseId)!.code });
      }
    }
  }
  await planSkus(tx, plan, here, warehouseId);
  // Settings of SKUs that stay behind, for this warehouse.
  plan.settingsDropped += await tx.skuWarehouseSetting.count({ where: { warehouseId, skuId: { notIn: here } } });

  const assigned = await tx.user.findMany({
    where: { allBusinessUnits: false, warehouseAccess: { some: { warehouseId } }, businessUnitAccess: { none: { businessUnitId: toUnit.id } } },
    select: { name: true, email: true },
    orderBy: { name: "asc" },
  });
  plan.usersGranted = assigned.map((u) => u.name ?? u.email);
  return plan;
}

// ── SKU ────────────────────────────────────────────────────────────────────────────────────────────────────────

async function planSku(tx: Tx, skuId: string, toUnitId: string): Promise<MovePlan> {
  const sku = await tx.sku.findUnique({ where: { id: skuId }, select: { id: true, code: true, name: true, businessUnitId: true } });
  if (!sku) throw new DomainError("notFound");
  const { fromUnit, toUnit } = await loadUnits(tx, sku.businessUnitId, toUnitId);
  const plan = emptyPlan("sku", sku.id, `${sku.code} — ${sku.name}`, fromUnit, toUnit);

  const live = await liveStock(tx, { skuIds: [skuId] });
  if (live.length > 0) {
    const warehouses = await tx.warehouse.findMany({ where: { id: { in: live.map((r) => r.warehouseId) } }, select: { code: true }, orderBy: { code: "asc" } });
    plan.blockers.push({ code: "skuHasStock", warehouses: warehouses.map((w) => w.code).join(", ") });
  }
  const open = await openForSkus(tx, [skuId]);
  if (open > 0) plan.blockers.push({ code: "openDocuments", count: open });
  await planSkus(tx, plan, [skuId], null);
  return plan;
}

// ── supplier ───────────────────────────────────────────────────────────────────────────────────────────────────

async function planSupplier(tx: Tx, supplierId: string, toUnitId: string): Promise<MovePlan> {
  const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, code: true, name: true, businessUnitId: true } });
  if (!supplier) throw new DomainError("notFound");
  const { fromUnit, toUnit } = await loadUnits(tx, supplier.businessUnitId, toUnitId);
  const plan = emptyPlan("supplier", supplier.id, `${supplier.code} — ${supplier.name}`, fromUnit, toUnit);

  const open = await inTurn([
    () => tx.purchaseOrder.count({ where: { supplierId, status: { in: [...OPEN.po] } } }),
    () => tx.goodsReceipt.count({ where: { supplierId, status: { in: [...OPEN.grn] } } }),
    () => tx.purchaseRequisition.count({ where: { supplierId, status: { in: [...OPEN.requisition] } } }),
  ]);
  if (open > 0) plan.blockers.push({ code: "openDocuments", count: open });
  const taken = await tx.supplier.findFirst({ where: { businessUnitId: toUnit.id, code: supplier.code, id: { not: supplierId } }, select: { code: true } });
  if (taken) plan.blockers.push({ code: "codeTaken", sku: taken.code });
  // Links to SKUs that do not belong to the target unit cannot come along.
  plan.supplierLinksDropped = await tx.skuSupplier.count({ where: { supplierId, sku: { businessUnitId: { not: toUnit.id } } } });
  return plan;
}

// ── entry points ───────────────────────────────────────────────────────────────────────────────────────────────

async function plan(tx: Tx, kind: MoveKind, id: string, toUnitId: string): Promise<MovePlan> {
  if (kind === "warehouse") return planWarehouse(tx, id, toUnitId);
  if (kind === "sku") return planSku(tx, id, toUnitId);
  return planSupplier(tx, id, toUnitId);
}

/** What a move would do, without doing it. */
export async function planUnitMove(actor: Actor, kind: MoveKind, id: string, toUnitId: string): Promise<MovePlan> {
  requireGroupAdmin(actor);
  return getDb().$transaction((tx) => plan(tx, kind, id, toUnitId));
}

/** Plan and apply a move in one transaction; refused with `unitMoveBlocked` when the plan has blockers. */
export async function applyUnitMove(actor: Actor, kind: MoveKind, id: string, toUnitId: string): Promise<MovePlan> {
  requireGroupAdmin(actor);
  return getDb().$transaction(async (tx) => {
    // The row being moved is locked first, so two moves of the same thing queue up.
    const table = kind === "warehouse" ? "warehouses" : kind === "sku" ? "skus" : "suppliers";
    await tx.$queryRawUnsafe(`SELECT 1 FROM "${table}" WHERE id = $1::uuid FOR UPDATE`, id);
    const result = await plan(tx, kind, id, toUnitId);
    if (result.blockers.length > 0) throw new DomainError("unitMoveBlocked");
    const target = result.toUnit.id;

    if (kind === "warehouse") {
      await tx.skuWarehouseSetting.deleteMany({ where: { warehouseId: id, skuId: { notIn: result.skus.map((s) => s.id) } } });
      await applySkus(tx, result, id);
      await tx.warehouse.update({ where: { id }, data: { businessUnitId: target } });
      const users = await tx.user.findMany({
        where: { allBusinessUnits: false, warehouseAccess: { some: { warehouseId: id } }, businessUnitAccess: { none: { businessUnitId: target } } },
        select: { id: true },
      });
      if (users.length > 0) await tx.userBusinessUnit.createMany({ data: users.map((u) => ({ userId: u.id, businessUnitId: target })) });
    } else if (kind === "sku") {
      await applySkus(tx, result, null);
    } else {
      await tx.skuSupplier.deleteMany({ where: { supplierId: id, sku: { businessUnitId: { not: target } } } });
      await tx.supplier.update({ where: { id }, data: { businessUnitId: target } });
    }

    await auditAs(tx, actor, {
      action: `businessUnit.move.${kind}`,
      entityType: kind === "warehouse" ? "Warehouse" : kind === "sku" ? "Sku" : "Supplier",
      entityId: id,
      warehouseId: kind === "warehouse" ? id : undefined,
      before: { businessUnit: result.fromUnit.code },
      after: {
        businessUnit: result.toUnit.code, skus: result.skus.map((s) => s.code), brandsCreated: result.brandsCreated,
        supplierLinksDropped: result.supplierLinksDropped, listingsDropped: result.listingsDropped, settingsDropped: result.settingsDropped, usersGranted: result.usersGranted,
      },
    });
    return result;
  });
}
