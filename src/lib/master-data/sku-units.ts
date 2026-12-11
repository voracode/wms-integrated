import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireBusinessUnit, requireCan, type Actor } from "../domain";

/**
 * The same article in several business units. SKUs are separate per unit (each company keeps its own master data), so
 * a group article has one SKU per unit that sells or stocks it. They are tied together by a SkuUnitLink, kept both ways;
 * where no link exists, the SKU with the same code is taken to be the same article.
 */

export interface LinkedSku {
  id: string;
  code: string;
  name: string;
  status: "ACTIVE" | "INACTIVE" | "DISCONTINUED";
  trackingType: "NONE" | "BATCH" | "SERIAL";
  /** true = from a saved link, false = matched by code. */
  linked: boolean;
}

/** For each SKU, its partner in the target unit: a saved link first, else the SKU with the same code. */
export async function resolveLinkedSkus(tx: Tx, skus: { id: string; code: string }[], targetUnitId: string): Promise<Map<string, LinkedSku>> {
  const result = new Map<string, LinkedSku>();
  if (skus.length === 0) return result;
  const select = { id: true, code: true, name: true, status: true, trackingType: true } as const;
  const links = await tx.skuUnitLink.findMany({
    where: { skuId: { in: skus.map((s) => s.id) }, linkedBusinessUnitId: targetUnitId },
    select: { skuId: true, linkedSku: { select } },
  });
  for (const link of links) result.set(link.skuId, { ...link.linkedSku, linked: true });
  const rest = skus.filter((s) => !result.has(s.id));
  if (rest.length > 0) {
    const twins = await tx.sku.findMany({ where: { businessUnitId: targetUnitId, code: { in: rest.map((s) => s.code) } }, select });
    for (const sku of rest) {
      const twin = twins.find((t) => t.code === sku.code);
      if (twin) result.set(sku.id, { ...twin, linked: false });
    }
  }
  return result;
}

/** Tie two SKUs of different units together, both ways, replacing what either had for the other's unit. */
export async function saveSkuLink(tx: Tx, a: { id: string; businessUnitId: string }, b: { id: string; businessUnitId: string }, actorId: string | null): Promise<void> {
  if (a.businessUnitId === b.businessUnitId) throw new DomainError("businessUnitMismatch");
  await tx.skuUnitLink.deleteMany({
    where: { OR: [{ skuId: a.id, linkedBusinessUnitId: b.businessUnitId }, { skuId: b.id, linkedBusinessUnitId: a.businessUnitId }] },
  });
  // The other sides of the replaced links no longer hold either.
  await tx.skuUnitLink.deleteMany({
    where: { OR: [{ linkedSkuId: a.id, sku: { businessUnitId: b.businessUnitId } }, { linkedSkuId: b.id, sku: { businessUnitId: a.businessUnitId } }] },
  });
  await tx.skuUnitLink.createMany({
    data: [
      { skuId: a.id, linkedSkuId: b.id, linkedBusinessUnitId: b.businessUnitId, createdById: actorId },
      { skuId: b.id, linkedSkuId: a.id, linkedBusinessUnitId: a.businessUnitId, createdById: actorId },
    ],
  });
}

/** Link a SKU to a SKU (by code) of another unit. */
export async function linkSkuToUnit(actor: Actor, skuId: string, targetSkuCode: string, targetUnitId: string): Promise<void> {
  requireCan(actor, "masterdata.manage");
  await getDb().$transaction(async (tx) => {
    const sku = await tx.sku.findUnique({ where: { id: skuId }, select: { id: true, code: true, businessUnitId: true } });
    if (!sku) throw new DomainError("notFound");
    requireBusinessUnit(actor, sku.businessUnitId);
    requireBusinessUnit(actor, targetUnitId);
    const target = await tx.sku.findUnique({
      where: { businessUnitId_code: { businessUnitId: targetUnitId, code: targetSkuCode.trim().toUpperCase() } },
      select: { id: true, code: true, businessUnitId: true },
    });
    if (!target) throw new DomainError("skuNotFound", { sku: targetSkuCode.trim() });
    await saveSkuLink(tx, sku, target, actor.id);
    await auditAs(tx, actor, { action: "sku.link", entityType: "Sku", entityId: sku.id, after: { linkedSku: target.code, linkedSkuId: target.id } });
  });
}

export async function unlinkSku(actor: Actor, skuId: string, targetUnitId: string): Promise<void> {
  requireCan(actor, "masterdata.manage");
  await getDb().$transaction(async (tx) => {
    const sku = await tx.sku.findUnique({ where: { id: skuId }, select: { id: true, businessUnitId: true } });
    if (!sku) throw new DomainError("notFound");
    requireBusinessUnit(actor, sku.businessUnitId);
    const link = await tx.skuUnitLink.findUnique({ where: { skuId_linkedBusinessUnitId: { skuId, linkedBusinessUnitId: targetUnitId } }, select: { linkedSkuId: true } });
    if (!link) return;
    await tx.skuUnitLink.deleteMany({ where: { OR: [{ skuId, linkedBusinessUnitId: targetUnitId }, { skuId: link.linkedSkuId, linkedSkuId: skuId }] } });
    await auditAs(tx, actor, { action: "sku.unlink", entityType: "Sku", entityId: skuId, before: { linkedSkuId: link.linkedSkuId } });
  });
}

/**
 * Create this SKU in another unit: same code, description, handling and barcodes, a brand of the same name in that
 * unit, and a default lot; the two are linked. Supplier links, prices per channel and stock stay with the original.
 * A category that belongs only to the original unit cannot come along (category codes are group-wide).
 */
export async function copySkuToUnit(actor: Actor, skuId: string, targetUnitId: string): Promise<{ id: string }> {
  requireCan(actor, "masterdata.manage");
  return getDb().$transaction(async (tx) => {
    const sku = await tx.sku.findUnique({
      where: { id: skuId },
      include: { category: { select: { code: true, businessUnitId: true } }, brandRef: { select: { code: true, name: true, logoUrl: true } }, barcodes: true },
    });
    if (!sku) throw new DomainError("notFound");
    requireBusinessUnit(actor, sku.businessUnitId);
    requireBusinessUnit(actor, targetUnitId);
    if (sku.businessUnitId === targetUnitId) throw new DomainError("businessUnitMismatch");
    const unit = await tx.businessUnit.findUnique({ where: { id: targetUnitId }, select: { code: true, isActive: true } });
    if (!unit?.isActive) throw new DomainError("notFound");
    if (sku.category.businessUnitId) throw new DomainError("skuCopyCategory", { category: sku.category.code });
    const taken = await tx.sku.findUnique({ where: { businessUnitId_code: { businessUnitId: targetUnitId, code: sku.code } }, select: { id: true } });
    if (taken) throw new DomainError("skuCopyExists", { sku: sku.code, unit: unit.code });

    const brandId = sku.brandRef
      ? (
          await tx.brand.upsert({
            where: { businessUnitId_code: { businessUnitId: targetUnitId, code: sku.brandRef.code } },
            update: {},
            create: { businessUnitId: targetUnitId, code: sku.brandRef.code, name: sku.brandRef.name, logoUrl: sku.brandRef.logoUrl },
            select: { id: true },
          })
        ).id
      : null;

    const copy = await tx.sku.create({
      data: {
        businessUnitId: targetUnitId, code: sku.code, name: sku.name, description: sku.description, categoryId: sku.categoryId, brandId, brand: sku.brand,
        baseUom: sku.baseUom, unitsPerCase: sku.unitsPerCase, trackingType: sku.trackingType, hasExpiry: sku.hasExpiry, shelfLifeDays: sku.shelfLifeDays,
        minRemainingShelfLifeDays: sku.minRemainingShelfLifeDays, allocationStrategy: sku.allocationStrategy, costingMethod: sku.costingMethod,
        standardCost: sku.standardCost, listPrice: sku.listPrice, weightKg: sku.weightKg, lengthCm: sku.lengthCm, widthCm: sku.widthCm, heightCm: sku.heightCm,
        temperatureClass: sku.temperatureClass, sizeClass: sku.sizeClass, isHazmat: sku.isHazmat, imageUrl: sku.imageUrl,
      },
      select: { id: true, businessUnitId: true },
    });
    await tx.batch.create({ data: { skuId: copy.id, batchNo: "DEFAULT", isDefault: true, notes: "System batch for untracked stock" } });
    if (sku.barcodes.length > 0) {
      // A barcode another SKU of the target unit already uses stays with that SKU.
      const clash = await tx.skuBarcode.findMany({ where: { businessUnitId: targetUnitId, barcode: { in: sku.barcodes.map((b) => b.barcode) } }, select: { barcode: true } });
      const free = sku.barcodes.filter((b) => !clash.some((c) => c.barcode === b.barcode));
      if (free.length > 0) {
        await tx.skuBarcode.createMany({ data: free.map((b) => ({ skuId: copy.id, barcode: b.barcode, type: b.type, packQty: b.packQty, isPrimary: b.isPrimary })) });
      }
    }
    await saveSkuLink(tx, sku, copy, actor.id);
    await auditAs(tx, actor, { action: "sku.copyToUnit", entityType: "Sku", entityId: copy.id, after: { code: sku.code, unit: unit.code, from: sku.id } });
    return { id: copy.id };
  });
}

export interface SkuInOtherUnit {
  unit: { id: string; code: string; name: string };
  sku: LinkedSku | null;
}

/** How this SKU appears in every other unit the user can see: linked, matched by code, or missing. */
export async function skuAcrossUnits(skuId: string, unitIds: string[]): Promise<SkuInOtherUnit[]> {
  const db = getDb();
  const sku = await db.sku.findUnique({ where: { id: skuId }, select: { id: true, code: true, businessUnitId: true } });
  if (!sku) return [];
  const units = await db.businessUnit.findMany({
    where: { id: { in: unitIds, not: sku.businessUnitId }, isActive: true },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true },
  });
  return Promise.all(
    units.map(async (unit) => ({ unit, sku: (await resolveLinkedSkus(db as unknown as Tx, [sku], unit.id)).get(sku.id) ?? null })),
  );
}
