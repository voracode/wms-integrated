/**
 * Business units, phase 5, tried against a real PostgreSQL:
 *   - master data that started in Vorakai moves to its own unit (a warehouse with its SKUs, a SKU without stock, a
 *     supplier), and what cannot move yet is refused with the reason;
 *   - a SKU is copied to another unit, or linked to a SKU with another code there;
 *   - the receiving unit asks for goods in its own SKUs, the sender maps them (the mapping is kept), and the goods are
 *     received through a GRN with QC and putaway;
 *   - each unit keeps its own accounting sync cursor.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INTER_UNIT_MARKUP_KEY } from "../accounting";
import { applyUnitMove, planUnitMove } from "../admin/unit-moves";
import { getDb } from "../db";
import { DomainError, type Actor } from "../domain";
import { recordQc } from "../inbound/qc";
import { postMovement } from "../inventory/posting";
import {
  approveTransfer, approveTransferRequest, cancelTransfer, createTransfer, createTransferRequest, receiveTransferIntoGrn, shipTransfer, suggestRequestMapping,
} from "../inventory/transfers";
import { valuationReceive } from "../inventory/valuation";
import { copySkuToUnit, linkSkuToUnit, resolveLinkedSkus } from "../master-data/sku-units";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string };
let brd: { id: string };
let lic: { id: string };
let admin: Actor;
let categoryId: string;
let dil: { id: string; code: string };
let brdDil: { id: string; code: string };
let dilBin: { id: string; code: string };
let previousMarkup: unknown;

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof DomainError && error.code === code);
}

async function newSku(unitId: string, code: string, extra: { brandId?: string } = {}) {
  const sku = await db.sku.create({ data: { code, name: `Phase 5 ${code}`, categoryId, businessUnitId: unitId, ...extra } });
  const batch = await db.batch.create({ data: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true } });
  return { ...sku, defaultBatchId: batch.id };
}

async function stockUp(input: { warehouseId: string; binId: string; skuId: string; batchId: string; qty: number; unitCost: string }) {
  await db.$transaction(async (tx) => {
    const item = await tx.sku.findUniqueOrThrow({ where: { id: input.skuId } });
    await valuationReceive(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: item.costingMethod, batchId: input.batchId, qty: input.qty, unitCost: input.unitCost, receivedAt: new Date() });
    await postMovement(tx, {
      warehouseId: input.warehouseId, binId: input.binId, skuId: input.skuId, batchId: input.batchId, status: "AVAILABLE",
      qty: input.qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL", unitCost: input.unitCost,
    });
  });
}

/** A small warehouse of its own (one storage bin), so moving it touches nothing the seed relies on. */
async function newWarehouse(unitId: string, code: string) {
  const warehouse = await db.warehouse.create({ data: { code, name: `Phase 5 ${code}`, businessUnitId: unitId } });
  const zone = await db.zone.create({ data: { warehouseId: warehouse.id, code: "S", name: "Storage", type: "STORAGE" } });
  const bin = await db.bin.create({ data: { warehouseId: warehouse.id, zoneId: zone.id, code: `${code}-01`, sizeClass: "LARGE" } });
  return { ...warehouse, binId: bin.id };
}

beforeAll(async () => {
  vrk = await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true } });
  brd = await db.businessUnit.findUniqueOrThrow({ where: { code: "BRD" }, select: { id: true } });
  lic = await db.businessUnit.findUniqueOrThrow({ where: { code: "LIC" }, select: { id: true } });
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds: [] };
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  brdDil = await db.warehouse.findUniqueOrThrow({ where: { code: "BRD-DIL" }, select: { id: true, code: true } });
  dilBin = await db.bin.findFirstOrThrow({
    where: { warehouseId: dil.id, status: "ACTIVE", sizeClass: { in: ["MEDIUM", "LARGE", "PALLET"] }, zone: { type: "STORAGE", temperatureClass: "AMBIENT" } },
    orderBy: { code: "desc" },
    select: { id: true, code: true },
  });
  previousMarkup = (await db.systemSetting.findUnique({ where: { key: INTER_UNIT_MARKUP_KEY } }))?.value;
  await db.systemSetting.upsert({ where: { key: INTER_UNIT_MARKUP_KEY }, update: { value: 10 }, create: { key: INTER_UNIT_MARKUP_KEY, value: 10 } });
});

afterAll(async () => {
  if (previousMarkup === undefined) await db.systemSetting.deleteMany({ where: { key: INTER_UNIT_MARKUP_KEY } });
  else await db.systemSetting.update({ where: { key: INTER_UNIT_MARKUP_KEY }, data: { value: previousMarkup as number } });
  await db.$disconnect();
});

describe("moving master data between units", () => {
  it("moves a SKU without stock, bringing its brand by name and dropping the old unit's links", async () => {
    const brand = await db.brand.create({ data: { businessUnitId: vrk.id, code: `B${uid}`, name: `Brand ${uid}` } });
    const sku = await newSku(vrk.id, `MV-${uid}`, { brandId: brand.id });
    const supplier = await db.supplier.findFirstOrThrow({ where: { businessUnitId: vrk.id } });
    await db.skuSupplier.create({ data: { skuId: sku.id, supplierId: supplier.id, unitCost: 1 } });
    await db.skuBarcode.create({ data: { skuId: sku.id, barcode: `89${uid}`, type: "EAN13", packQty: 1, isPrimary: true } });

    const plan = await planUnitMove(admin, "sku", sku.id, lic.id);
    expect(plan.blockers).toEqual([]);
    expect(plan.supplierLinksDropped).toBe(1);
    expect(plan.brandsCreated).toEqual([`Brand ${uid}`]);

    await applyUnitMove(admin, "sku", sku.id, lic.id);
    const moved = await db.sku.findUniqueOrThrow({ where: { id: sku.id }, include: { brandRef: true, barcodes: true, suppliers: true } });
    expect(moved.businessUnitId).toBe(lic.id);
    expect(moved.brandRef?.businessUnitId).toBe(lic.id);
    expect(moved.brandRef?.code).toBe(brand.code);
    expect(moved.suppliers).toHaveLength(0);
    // Barcodes follow their SKU's unit.
    expect(moved.barcodes.every((b) => b.businessUnitId === lic.id)).toBe(true);
    expect(await db.auditLog.count({ where: { action: "businessUnit.move.sku", entityId: sku.id } })).toBe(1);
  });

  it("refuses to move a SKU that holds stock, and says where", async () => {
    const sku = await newSku(vrk.id, `MVS-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: sku.id, batchId: sku.defaultBatchId, qty: 3, unitCost: "1.0000" });
    const plan = await planUnitMove(admin, "sku", sku.id, lic.id);
    expect(plan.blockers).toContainEqual({ code: "skuHasStock", warehouses: dil.code });
    await rejects(applyUnitMove(admin, "sku", sku.id, lic.id), "unitMoveBlocked");
    // And the database refuses it outright too.
    await expect(db.sku.update({ where: { id: sku.id }, data: { businessUnitId: lic.id } })).rejects.toThrow(/wms_unit/);
  });

  it("moves a warehouse with the SKUs stored in it, and gives its staff access to the new unit", async () => {
    const warehouse = await newWarehouse(vrk.id, `MW${uid.slice(0, 6)}`);
    const sku = await newSku(vrk.id, `MVW-${uid}`);
    await stockUp({ warehouseId: warehouse.id, binId: warehouse.binId, skuId: sku.id, batchId: sku.defaultBatchId, qty: 7, unitCost: "4.0000" });
    const clerk = await db.user.create({ data: { email: `mv-${uid.toLowerCase()}@wms.local`, name: `Mover ${uid}`, role: "OPERATOR", passwordHash: "!", isActive: false, allWarehouses: false, allBusinessUnits: false } });
    await db.userBusinessUnit.create({ data: { userId: clerk.id, businessUnitId: vrk.id } });
    await db.userWarehouse.create({ data: { userId: clerk.id, warehouseId: warehouse.id } });

    const plan = await planUnitMove(admin, "warehouse", warehouse.id, lic.id);
    expect(plan.blockers).toEqual([]);
    expect(plan.skus.map((s) => s.code)).toEqual([sku.code]);
    expect(plan.usersGranted).toEqual([clerk.name]);

    await applyUnitMove(admin, "warehouse", warehouse.id, lic.id);
    expect((await db.warehouse.findUniqueOrThrow({ where: { id: warehouse.id } })).businessUnitId).toBe(lic.id);
    expect((await db.sku.findUniqueOrThrow({ where: { id: sku.id } })).businessUnitId).toBe(lic.id);
    expect(await db.userBusinessUnit.count({ where: { userId: clerk.id, businessUnitId: lic.id } })).toBe(1);
    // The stock stayed where it was, now in the new unit's books.
    const value = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: warehouse.id, skuId: sku.id } } });
    expect(value.totalValue.toString()).toBe("28");
  });

  it("refuses to move a warehouse whose SKUs are stocked elsewhere too", async () => {
    const warehouse = await newWarehouse(vrk.id, `MX${uid.slice(0, 6)}`);
    const sku = await newSku(vrk.id, `MVX-${uid}`);
    await stockUp({ warehouseId: warehouse.id, binId: warehouse.binId, skuId: sku.id, batchId: sku.defaultBatchId, qty: 1, unitCost: "1.0000" });
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: sku.id, batchId: sku.defaultBatchId, qty: 1, unitCost: "1.0000" });
    const plan = await planUnitMove(admin, "warehouse", warehouse.id, lic.id);
    expect(plan.blockers).toContainEqual({ code: "skuStockedElsewhere", sku: sku.code, warehouse: dil.code });
  });

  it("moves a supplier, dropping its links to SKUs that stay behind", async () => {
    const supplier = await db.supplier.create({ data: { businessUnitId: vrk.id, code: `SP${uid}`, name: `Supplier ${uid}` } });
    const sku = await newSku(vrk.id, `MVP-${uid}`);
    await db.skuSupplier.create({ data: { skuId: sku.id, supplierId: supplier.id, unitCost: 1 } });
    const plan = await planUnitMove(admin, "supplier", supplier.id, brd.id);
    expect(plan.supplierLinksDropped).toBe(1);
    await applyUnitMove(admin, "supplier", supplier.id, brd.id);
    expect((await db.supplier.findUniqueOrThrow({ where: { id: supplier.id } })).businessUnitId).toBe(brd.id);
    expect(await db.skuSupplier.count({ where: { supplierId: supplier.id } })).toBe(0);
  });
});

describe("the same SKU in several units", () => {
  it("copies a SKU to another unit with its barcodes, linked both ways", async () => {
    const sku = await newSku(vrk.id, `CP-${uid}`);
    await db.skuBarcode.create({ data: { skuId: sku.id, barcode: `77${uid}`, type: "EAN13", packQty: 1, isPrimary: true } });
    const { id } = await copySkuToUnit(admin, sku.id, brd.id);
    const copy = await db.sku.findUniqueOrThrow({ where: { id }, include: { barcodes: true, batches: true } });
    expect([copy.businessUnitId, copy.code, copy.name]).toEqual([brd.id, sku.code, sku.name]);
    expect(copy.barcodes.map((b) => b.barcode)).toEqual([`77${uid}`]);
    expect(copy.batches.filter((b) => b.isDefault)).toHaveLength(1);
    expect(await db.skuUnitLink.count({ where: { OR: [{ skuId: sku.id, linkedSkuId: id }, { skuId: id, linkedSkuId: sku.id }] } })).toBe(2);
    await rejects(copySkuToUnit(admin, sku.id, brd.id), "skuCopyExists");
  });

  it("links SKUs with different codes; a transfer then uses the link", async () => {
    const ours = await newSku(vrk.id, `LK-${uid}`);
    const theirs = await newSku(brd.id, `LKB-${uid}`);
    await linkSkuToUnit(admin, ours.id, theirs.code, brd.id);
    const resolved = await resolveLinkedSkus(db, [ours], brd.id);
    expect(resolved.get(ours.id)).toMatchObject({ id: theirs.id, linked: true });

    const { id } = await createTransfer(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, submit: false, lines: [{ skuId: ours.id, qty: 1 }] });
    expect((await db.stockTransferLine.findFirstOrThrow({ where: { transferId: id } })).toSkuId).toBe(theirs.id);
    await cancelTransfer(admin, id);
    // A link joins two DIFFERENT units.
    await expect(db.skuUnitLink.create({ data: { skuId: ours.id, linkedSkuId: (await newSku(vrk.id, `LKS-${uid}`)).id } })).rejects.toThrow(/wms_unit/);
  });
});

describe("requests from the receiving unit", () => {
  it("is asked in the receiver's SKUs, mapped by the sender, and received through a GRN with QC", async () => {
    const theirs = await newSku(brd.id, `RQB-${uid}`);
    const ours = await newSku(vrk.id, `RQV-${uid}`);
    await stockUp({ warehouseId: dil.id, binId: dilBin.id, skuId: ours.id, batchId: ours.defaultBatchId, qty: 50, unitCost: "2.0000" });

    // The receiving unit may not ask in the sender's SKUs, nor ask itself.
    await rejects(createTransferRequest(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, lines: [{ skuId: ours.id, qty: 1 }] }), "businessUnitMismatch");
    const bcu = await db.warehouse.findUniqueOrThrow({ where: { code: "BCU" } });
    await rejects(createTransferRequest(admin, { fromWarehouseId: bcu.id, toWarehouseId: dil.id, notes: null, lines: [{ skuId: ours.id, qty: 1 }] }), "transferRequestSameUnit");

    const { id } = await createTransferRequest(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: "Need rice", lines: [{ skuId: theirs.id, qty: 20 }] });
    const request = await db.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true, requestLines: true } });
    expect([request.status, request.kind, request.requestedByReceiver]).toEqual(["REQUESTED", "INTER_UNIT", true]);
    expect(request.lines).toHaveLength(0);
    // Not approvable without the mapping; no suggestion yet (different codes, no link).
    await rejects(approveTransfer(admin, id), "transferNeedsLines");
    expect((await suggestRequestMapping(id)).size).toBe(0);

    const requestLine = request.requestLines[0]!;
    await rejects(approveTransferRequest(admin, id, []), "transferRequestUnmapped");
    await approveTransferRequest(admin, id, [{ requestLineId: requestLine.id, skuCode: ours.code }]);
    const approved = await db.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(approved.status).toBe("APPROVED");
    expect(approved.lines.map((l) => [l.skuId, l.toSkuId, l.qtyRequested.toString()])).toEqual([[ours.id, theirs.id, "20"]]);

    await shipTransfer(admin, id);
    const { grnId } = await receiveTransferIntoGrn(admin, id);
    const grn = await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId }, include: { lines: true, supplier: true } });
    expect([grn.status, grn.stockTransferId, grn.warehouseId]).toEqual(["QC_PENDING", id, brdDil.id]);
    // The sender is the receiver's supplier.
    expect([grn.supplier.code, grn.supplier.businessUnitId]).toEqual(["VRK", brd.id]);
    expect(grn.lines.map((l) => [l.skuId, l.qtyReceived.toString(), l.unitCost.toString()])).toEqual([[theirs.id, "20", "2.2"]]);
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id } })).status).toBe("RECEIVED");
    expect(await db.stockBalance.aggregate({ where: { warehouseId: brdDil.id, skuId: theirs.id, status: "PENDING_QC" }, _sum: { qtyOnHand: true } })).toMatchObject({ _sum: { qtyOnHand: expect.anything() } });
    const value = await db.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId: brdDil.id, skuId: theirs.id } } });
    expect(value.totalValue.toString()).toBe("44");
    const purchase = await db.journalEntry.findFirstOrThrow({ where: { referenceId: id, type: "INTER_UNIT_PURCHASE" } });
    expect([purchase.businessUnitId, purchase.totalAmount.toString()]).toEqual([brd.id, "44"]);

    // QC and putaway as for a purchase.
    const { tasks } = await recordQc(admin, grnId, [{ lineId: grn.lines[0]!.id, damaged: 2, quarantined: 0 }]);
    expect(tasks).toBeGreaterThan(0);
    expect((await db.goodsReceipt.findUniqueOrThrow({ where: { id: grnId } })).status).toBe("PUTAWAY_PENDING");

    // The mapping was kept: the next request fills itself in.
    const next = await createTransferRequest(admin, { fromWarehouseId: dil.id, toWarehouseId: brdDil.id, notes: null, lines: [{ skuId: theirs.id, qty: 1 }] });
    const suggestion = [...(await suggestRequestMapping(next.id)).values()][0];
    expect(suggestion).toMatchObject({ code: ours.code, linked: true });
    await cancelTransfer(admin, next.id);
  });
});

describe("accounting sync per unit", () => {
  it("keeps one cursor per unit for the same system and resource", async () => {
    const resource = `phase5-${uid}`;
    await db.integrationSyncState.create({ data: { businessUnitId: vrk.id, system: "ERP", resource } });
    await db.integrationSyncState.create({ data: { businessUnitId: brd.id, system: "ERP", resource } });
    await expect(db.integrationSyncState.create({ data: { businessUnitId: brd.id, system: "ERP", resource } })).rejects.toThrow();
    expect(await db.integrationSyncState.count({ where: { resource } })).toBe(2);
  });
});
