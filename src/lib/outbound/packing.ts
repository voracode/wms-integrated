import { Prisma } from "@/generated/prisma/client";

import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { resolveSkuCode } from "../inbound/lookup";
import { nextNumber } from "../numbering";
import { isValidQuantity } from "../quantity";

import { lineNeed, lockOrder } from "./orders";

/**
 * Packing with scan verification. Every unit that goes into a carton is scanned (serial-numbered goods one serial
 * at a time), against what was actually picked for that order, so a wrong or surplus item is refused on the spot and
 * a carton can only be closed with items that belong to the order.
 *
 *   package: OPEN → PACKED → LABELED → SHIPPED          order: PICKED → PACKING → PACKED
 *
 * `SalesOrderLine.qtyPacked` always equals the units sitting in cartons (open or closed); the order is PACKED when
 * every line is fully packed and no carton is still open.
 */

const MAX_DIMENSION_CM = 1000;
const MAX_WEIGHT_KG = 100_000;

async function lockPackage(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM packages WHERE id = ${id}::uuid FOR UPDATE`;
  const pkg = await tx.package.findUnique({ where: { id }, include: { warehouse: { select: { code: true } } } });
  if (!pkg) throw new DomainError("notFound");
  return pkg;
}

/** Open a carton for an order that has been picked (or return the carton already open). */
export async function openPackage(actor: Actor, orderId: string): Promise<{ id: string; packageNumber: string }> {
  requireCan(actor, "outbound.pack");
  return getDb().$transaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    requireWarehouse(actor, order.warehouseId);
    if (order.status !== "PICKED" && order.status !== "PACKING") throw new DomainError("packOrderNotReady");

    const existing = await tx.package.findFirst({ where: { salesOrderId: orderId, status: "OPEN" }, select: { id: true, packageNumber: true } });
    if (existing) return existing;
    if (order.lines.every((l) => l.qtyPacked.gte(lineNeed(l)))) throw new DomainError("packNothingLeft");

    const warehouse = await tx.warehouse.findUniqueOrThrow({ where: { id: order.warehouseId }, select: { code: true } });
    const pkg = await tx.package.create({
      data: { packageNumber: await nextNumber(tx, "PK", warehouse.code), warehouseId: order.warehouseId, salesOrderId: orderId, status: "OPEN" },
      select: { id: true, packageNumber: true },
    });
    if (order.status === "PICKED") await tx.salesOrder.update({ where: { id: orderId }, data: { status: "PACKING" } });
    await auditAs(tx, actor, { action: "package.open", entityType: "Package", entityId: pkg.id, warehouseId: order.warehouseId, after: { package: pkg.packageNumber, order: order.orderNumber } });
    return pkg;
  });
}

export interface ScanPackInput {
  packageId: string;
  /** Item barcode or SKU code. A case barcode counts for its whole case. */
  code: string;
  /** Scans of the same item at once (for people who key a quantity instead of scanning each unit). */
  qty?: number;
  /** Serial-numbered goods: the unit's serial number. */
  serialNo?: string;
}

/** Put scanned goods into the open carton. Refuses anything the order did not pick or has already packed. */
export async function scanPackItem(actor: Actor, input: ScanPackInput): Promise<{ sku: string; units: number }> {
  requireCan(actor, "outbound.pack");
  const times = input.qty ?? 1;
  if (!isValidQuantity(times) || times > 1_000_000) throw new DomainError("invalidQuantity");

  return getDb().$transaction(async (tx) => {
    const pkg = await lockPackage(tx, input.packageId);
    requireWarehouse(actor, pkg.warehouseId);
    if (pkg.status !== "OPEN") throw new DomainError("packageClosed");
    const order = await lockOrder(tx, pkg.salesOrderId);

    const scanned = await resolveSkuCode(tx, pkg.warehouseId, input.code);
    if (!scanned) throw new DomainError("unknownCode");
    const { sku } = scanned;
    const units = times * scanned.packQty;
    const serial = sku.trackingType === "SERIAL";
    if (serial && units !== 1) throw new DomainError("packSerialOneByOne");

    // The line of this SKU that still has picked-but-unpacked units.
    const line = order.lines.find((l) => l.skuId === sku.id && l.qtyPicked.sub(l.qtyPacked).gt(0));
    if (!line) {
      const known = order.lines.some((l) => l.skuId === sku.id);
      throw new DomainError(known ? "packOverScan" : "packItemNotInOrder", { sku: sku.code });
    }
    const room = line.qtyPicked.sub(line.qtyPacked);
    if (room.lt(units)) throw new DomainError("packOverScan", { sku: sku.code, max: room.toNumber() });

    const now = new Date();
    if (serial) {
      const serialNo = input.serialNo?.trim();
      if (!serialNo) throw new DomainError("packSerialRequired", { sku: sku.code });
      // The unit must have been PICKED: reserved units still sit on their shelf, picked ones are in the staging area.
      const unit = await tx.serialNumber.findFirst({ where: { skuId: sku.id, serialNo, salesOrderLineId: line.id, status: "ALLOCATED", bin: { zone: { type: "STAGING" } } } });
      if (!unit) throw new DomainError("packWrongSerial", { serial: serialNo });
      // A unit that was sold, returned and sold again has an old carton on file: only this order line counts.
      if (await tx.packageItem.findFirst({ where: { serialNumberId: unit.id, salesOrderLineId: line.id }, select: { id: true } })) throw new DomainError("packSerialAlreadyPacked", { serial: serialNo });
      await tx.packageItem.create({
        data: { packageId: pkg.id, salesOrderLineId: line.id, skuId: sku.id, batchId: unit.batchId, serialNumberId: unit.id, qty: 1, scannedAt: now },
      });
    } else {
      // Record which lot the goods came from: the first picked lot that still has unassigned units.
      const picked = await tx.stockAllocation.findMany({ where: { salesOrderLineId: line.id, status: "PICKED" }, orderBy: [{ allocatedAt: "asc" }, { id: "asc" }] });
      const packedSoFar = await tx.packageItem.groupBy({ by: ["batchId"], where: { salesOrderLineId: line.id }, _sum: { qty: true } });
      const used = new Map(packedSoFar.map((p) => [p.batchId ?? "", p._sum.qty ?? new Prisma.Decimal(0)]));
      const perBatch = new Map<string, Prisma.Decimal>();
      for (const allocation of picked) perBatch.set(allocation.batchId, (perBatch.get(allocation.batchId) ?? new Prisma.Decimal(0)).add(allocation.qty));
      // Units are shared out lot by lot, so a case that straddles two lots is recorded against both.
      let left = new Prisma.Decimal(units);
      const shares: { batchId: string | null; qty: Prisma.Decimal }[] = [];
      for (const [id, qty] of perBatch) {
        if (left.lte(0)) break;
        const free = qty.sub(used.get(id) ?? 0);
        if (free.lte(0)) continue;
        const take = Prisma.Decimal.min(free, left);
        shares.push({ batchId: id, qty: take });
        left = left.sub(take);
      }
      if (left.gt(0)) shares.push({ batchId: null, qty: left });
      for (const share of shares) {
        const item = await tx.packageItem.findFirst({ where: { packageId: pkg.id, salesOrderLineId: line.id, batchId: share.batchId } });
        if (item) await tx.packageItem.update({ where: { id: item.id }, data: { qty: { increment: share.qty }, scannedAt: now } });
        else await tx.packageItem.create({ data: { packageId: pkg.id, salesOrderLineId: line.id, skuId: sku.id, batchId: share.batchId, qty: share.qty, scannedAt: now } });
      }
    }
    await tx.salesOrderLine.update({ where: { id: line.id }, data: { qtyPacked: { increment: units } } });
    return { sku: sku.code, units };
  });
}

/** Take a scanned item back out of the open carton. */
export async function removePackItem(actor: Actor, itemId: string): Promise<void> {
  requireCan(actor, "outbound.pack");
  await getDb().$transaction(async (tx) => {
    const found = await tx.packageItem.findUnique({ where: { id: itemId }, select: { packageId: true } });
    if (!found) throw new DomainError("notFound");
    const pkg = await lockPackage(tx, found.packageId);
    requireWarehouse(actor, pkg.warehouseId);
    if (pkg.status !== "OPEN") throw new DomainError("packageClosed");
    // Read again under the carton lock: a double submit or a concurrent discard must not turn into a database error.
    const item = await tx.packageItem.findUnique({ where: { id: itemId }, select: { id: true, qty: true, salesOrderLineId: true } });
    if (!item) throw new DomainError("notFound");
    await tx.$queryRaw`SELECT 1 FROM sales_order_lines WHERE id = ${item.salesOrderLineId}::uuid FOR UPDATE`;
    await tx.packageItem.delete({ where: { id: item.id } });
    await tx.salesOrderLine.update({ where: { id: item.salesOrderLineId }, data: { qtyPacked: { decrement: item.qty } } });
  });
}

export interface ClosePackageInput {
  packageId: string;
  weightKg?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
}

const validDimension = (value: number | null | undefined, max: number): boolean => value === null || value === undefined || (Number.isFinite(value) && value > 0 && value <= max);

/** Seal the carton. When it was the last one the order becomes PACKED and is ready for a label. */
export async function closePackage(actor: Actor, input: ClosePackageInput): Promise<{ orderPacked: boolean }> {
  requireCan(actor, "outbound.pack");
  if (![input.lengthCm, input.widthCm, input.heightCm].every((d) => validDimension(d, MAX_DIMENSION_CM)) || !validDimension(input.weightKg, MAX_WEIGHT_KG)) {
    throw new DomainError("packInvalidMeasure");
  }

  return getDb().$transaction(async (tx) => {
    const pkg = await lockPackage(tx, input.packageId);
    requireWarehouse(actor, pkg.warehouseId);
    if (pkg.status !== "OPEN") throw new DomainError("packageClosed");
    const order = await lockOrder(tx, pkg.salesOrderId);

    const items = await tx.packageItem.findMany({ where: { packageId: pkg.id }, include: { sku: { select: { weightKg: true } } } });
    if (items.length === 0) throw new DomainError("packageEmpty");

    // Default weight: what the catalogue says the contents weigh.
    const computed = items.reduce((sum, i) => sum.add((i.sku.weightKg ?? new Prisma.Decimal(0)).mul(i.qty)), new Prisma.Decimal(0));
    const weight = input.weightKg ? new Prisma.Decimal(input.weightKg) : computed.gt(0) ? computed : null;
    const now = new Date();
    await tx.package.update({
      where: { id: pkg.id },
      data: {
        status: "PACKED", scanVerified: true, packedById: actor.id, packedAt: now,
        weightKg: weight?.toDecimalPlaces(3) ?? null, lengthCm: input.lengthCm ?? null, widthCm: input.widthCm ?? null, heightCm: input.heightCm ?? null,
      },
    });
    await tx.laborLog.create({
      data: {
        userId: actor.id, warehouseId: pkg.warehouseId, activity: "PACKING", referenceType: "SALES_ORDER", referenceId: order.id,
        startedAt: pkg.createdAt, endedAt: now, durationSeconds: Math.max(0, Math.round((now.getTime() - pkg.createdAt.getTime()) / 1000)),
        units: Math.round(items.reduce((s, i) => s + i.qty.toNumber(), 0)),
      },
    });

    const fresh = await tx.salesOrderLine.findMany({ where: { salesOrderId: order.id } });
    const stillOpen = await tx.package.count({ where: { salesOrderId: order.id, status: "OPEN" } });
    const orderPacked = stillOpen === 0 && fresh.every((l) => l.qtyPacked.gte(lineNeed(l)));
    if (orderPacked) await tx.salesOrder.update({ where: { id: order.id }, data: { status: "PACKED" } });
    await auditAs(tx, actor, { action: "package.close", entityType: "Package", entityId: pkg.id, warehouseId: pkg.warehouseId, after: { package: pkg.packageNumber, items: items.length, orderPacked } });
    return { orderPacked };
  });
}

/** Throw away an open carton: its scans are undone and the units are free to pack again. */
export async function discardPackage(actor: Actor, packageId: string): Promise<void> {
  requireCan(actor, "outbound.pack");
  await getDb().$transaction(async (tx) => {
    const pkg = await lockPackage(tx, packageId);
    requireWarehouse(actor, pkg.warehouseId);
    if (pkg.status !== "OPEN") throw new DomainError("packageClosed");
    await lockOrder(tx, pkg.salesOrderId);
    const items = await tx.packageItem.findMany({ where: { packageId } });
    for (const item of items) await tx.salesOrderLine.update({ where: { id: item.salesOrderLineId }, data: { qtyPacked: { decrement: item.qty } } });
    await tx.package.delete({ where: { id: packageId } });
    await auditAs(tx, actor, { action: "package.discard", entityType: "Package", entityId: packageId, warehouseId: pkg.warehouseId, before: { package: pkg.packageNumber, items: items.length } });
  });
}
