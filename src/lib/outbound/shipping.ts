import { randomUUID } from "node:crypto";

import { Prisma, type CostingMethod } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts, orderJournalRef } from "../accounting";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireCan, requireWarehouse, type Actor } from "../domain";
import { postMovement } from "../inventory/posting";
import { lockValuation, valuationIssueValue } from "../inventory/valuation";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";

import { isValidSignature, normalizeCode } from "./common";
import { lineNeed, lockOrder } from "./orders";

/**
 * Shipping documents and the courier handover.
 *
 *   shipment: PENDING → LABEL_CREATED → MANIFESTED → HANDED_OVER → IN_TRANSIT → DELIVERED     (CANCELLED before a manifest)
 *   manifest: OPEN → CLOSED → HANDED_OVER
 *
 * A label (shipment with its AWB) is made for a fully packed order. Labels of one courier are collected on a manifest;
 * at handover every parcel is scanned against the manifest, the courier signs, and ONLY THEN does the stock leave the
 * books (SHIP movements from staging, COGS journal, order SHIPPED, `order.shipped` event for the ERP/marketplace).
 */

const MAX_MANIFEST_SHIPMENTS = 500;
const text = (value: string | null | undefined, max: number): string | null => {
  const v = value?.trim();
  if (!v) return null;
  if (v.length > max) throw new DomainError("tooLong");
  return v;
};

// ── label ────────────────────────────────────────────────────────────────────

/** Create the shipment and its AWB for a packed order. (Rate shopping and carrier booking join in Phase 6.) */
export async function createShipment(actor: Actor, input: { orderId: string; courierId: string; serviceLevel?: string | null }): Promise<{ id: string; awbNumber: string }> {
  requireCan(actor, "outbound.ship");
  return getDb().$transaction(async (tx) => {
    const order = await lockOrder(tx, input.orderId);
    requireWarehouse(actor, order.warehouseId);
    if (order.status !== "PACKED") throw new DomainError("shipOrderNotPacked");
    if (await tx.shipment.findFirst({ where: { salesOrderId: order.id, status: { not: "CANCELLED" } }, select: { id: true } })) throw new DomainError("shipAlreadyLabelled");

    const courier = await tx.courier.findFirst({ where: { id: input.courierId, isActive: true } });
    if (!courier) throw new DomainError("courierRequired");
    const serviceLevel = text(input.serviceLevel, 40);
    if (serviceLevel && courier.serviceLevels.length > 0 && !courier.serviceLevels.includes(serviceLevel)) throw new DomainError("courierServiceInvalid");

    const packages = await tx.package.findMany({ where: { salesOrderId: order.id, status: "PACKED" } });
    if (packages.length === 0 || (await tx.package.count({ where: { salesOrderId: order.id, status: { not: "PACKED" } } })) > 0) throw new DomainError("shipOrderNotPacked");

    const warehouse = await tx.warehouse.findUniqueOrThrow({ where: { id: order.warehouseId }, select: { code: true } });
    const now = new Date();
    const awbNumber = await nextNumber(tx, "AWB", courier.code, now, 7);
    const weight = packages.reduce((s, p) => s.add(p.weightKg ?? 0), new Prisma.Decimal(0));
    const shipment = await tx.shipment.create({
      data: {
        shipmentNumber: await nextNumber(tx, "SH", warehouse.code, now),
        warehouseId: order.warehouseId, salesOrderId: order.id, courierId: courier.id, status: "LABEL_CREATED",
        awbNumber, serviceLevel: serviceLevel ?? order.shippingMethod ?? null, weightKg: weight.gt(0) ? weight.toDecimalPlaces(3) : null,
      },
      select: { id: true, shipmentNumber: true },
    });
    await tx.shipment.update({ where: { id: shipment.id }, data: { labelUrl: `/outbound/shipping/${shipment.id}/label` } });
    await tx.package.updateMany({ where: { id: { in: packages.map((p) => p.id) } }, data: { status: "LABELED", shipmentId: shipment.id } });
    await tx.shipmentTrackingEvent.create({
      data: { shipmentId: shipment.id, externalEventId: `WMS-LABEL-${shipment.id}`, status: "LABEL_CREATED", description: "Shipping label created", location: warehouse.code, occurredAt: now, source: "WMS" },
    });
    await enqueueEvent(tx, {
      aggregateType: "Shipment", aggregateId: shipment.id, eventType: "shipment.created", dedupeKey: `shipment.created:${shipment.id}`,
      warehouseId: order.warehouseId, correlationId: order.orderNumber,
      payload: { shipment: shipment.shipmentNumber, order: order.orderNumber, courier: courier.code, awbNumber, parcels: packages.length, weightKg: weight.toFixed(3) },
    });
    await auditAs(tx, actor, { action: "shipment.create", entityType: "Shipment", entityId: shipment.id, warehouseId: order.warehouseId, after: { shipment: shipment.shipmentNumber, awbNumber, courier: courier.code } });
    return { id: shipment.id, awbNumber };
  });
}

/** Withdraw a label that is not on a manifest yet (wrong courier, wrong address): the order goes back to PACKED. */
export async function cancelShipment(actor: Actor, shipmentId: string): Promise<void> {
  requireCan(actor, "outbound.ship");
  await getDb().$transaction(async (tx) => {
    const found = await tx.shipment.findUnique({ where: { id: shipmentId }, select: { salesOrderId: true } });
    if (!found) throw new DomainError("notFound");
    await lockOrder(tx, found.salesOrderId);
    await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${shipmentId}::uuid FOR UPDATE`;
    const shipment = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
    requireWarehouse(actor, shipment.warehouseId);
    if (shipment.status !== "LABEL_CREATED") throw new DomainError("invalidState");

    await tx.package.updateMany({ where: { shipmentId }, data: { status: "PACKED", shipmentId: null } });
    await tx.shipment.update({ where: { id: shipmentId }, data: { status: "CANCELLED", awbNumber: null } });
    await tx.shipmentTrackingEvent.create({
      data: { shipmentId, externalEventId: `WMS-CANCEL-${shipmentId}`, status: "CANCELLED", description: "Label withdrawn", occurredAt: new Date(), source: "WMS" },
    });
    await auditAs(tx, actor, { action: "shipment.cancel", entityType: "Shipment", entityId: shipmentId, warehouseId: shipment.warehouseId, before: { awb: shipment.awbNumber } });
  });
}

// ── manifest ─────────────────────────────────────────────────────────────────

async function lockManifest(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM dispatch_manifests WHERE id = ${id}::uuid FOR UPDATE`;
  const manifest = await tx.dispatchManifest.findUnique({ where: { id }, include: { courier: { select: { code: true } }, warehouse: { select: { code: true } } } });
  if (!manifest) throw new DomainError("notFound");
  return manifest;
}

export async function createManifest(actor: Actor, input: { warehouseId: string; courierId: string }): Promise<{ id: string; manifestNumber: string }> {
  requireCan(actor, "outbound.ship");
  requireWarehouse(actor, input.warehouseId);
  return getDb().$transaction(async (tx) => {
    const [warehouse, courier] = await Promise.all([
      tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true }, select: { code: true } }),
      tx.courier.findFirst({ where: { id: input.courierId, isActive: true }, select: { id: true } }),
    ]);
    if (!warehouse) throw new DomainError("warehouseRequired");
    if (!courier) throw new DomainError("courierRequired");
    const manifest = await tx.dispatchManifest.create({
      data: { manifestNumber: await nextNumber(tx, "MF", warehouse.code), warehouseId: input.warehouseId, courierId: courier.id, status: "OPEN", createdById: actor.id },
      select: { id: true, manifestNumber: true },
    });
    await auditAs(tx, actor, { action: "manifest.create", entityType: "DispatchManifest", entityId: manifest.id, warehouseId: input.warehouseId, after: { manifest: manifest.manifestNumber } });
    return manifest;
  });
}

/** Scan a parcel's AWB onto the open manifest of its courier. */
export async function addShipmentToManifest(actor: Actor, manifestId: string, awb: string): Promise<{ shipmentNumber: string }> {
  requireCan(actor, "outbound.ship");
  return getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "OPEN") throw new DomainError("manifestNotOpen");

    const shipment = await tx.shipment.findFirst({ where: { awbNumber: { equals: awb.trim(), mode: "insensitive" } } });
    if (!shipment) throw new DomainError("awbUnknown");
    await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${shipment.id}::uuid FOR UPDATE`;
    const fresh = await tx.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    if (fresh.warehouseId !== manifest.warehouseId || fresh.courierId !== manifest.courierId) throw new DomainError("awbWrongCourier", { courier: manifest.courier.code });
    if (fresh.manifestId === manifest.id) throw new DomainError("awbAlreadyOnManifest");
    if (fresh.status !== "LABEL_CREATED" || fresh.manifestId) throw new DomainError("awbNotAvailable");
    if ((await tx.shipment.count({ where: { manifestId } })) >= MAX_MANIFEST_SHIPMENTS) throw new DomainError("manifestFull", { max: MAX_MANIFEST_SHIPMENTS });

    await tx.shipment.update({ where: { id: fresh.id }, data: { status: "MANIFESTED", manifestId } });
    await auditAs(tx, actor, { action: "manifest.add", entityType: "DispatchManifest", entityId: manifestId, warehouseId: manifest.warehouseId, after: { awb: fresh.awbNumber, shipment: fresh.shipmentNumber } });
    return { shipmentNumber: fresh.shipmentNumber };
  });
}

export async function removeShipmentFromManifest(actor: Actor, manifestId: string, shipmentId: string): Promise<void> {
  requireCan(actor, "outbound.ship");
  await getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "OPEN") throw new DomainError("manifestNotOpen");
    const changed = await tx.shipment.updateMany({ where: { id: shipmentId, manifestId, status: "MANIFESTED" }, data: { status: "LABEL_CREATED", manifestId: null } });
    if (changed.count !== 1) throw new DomainError("notFound");
    await auditAs(tx, actor, { action: "manifest.remove", entityType: "DispatchManifest", entityId: manifestId, warehouseId: manifest.warehouseId, after: { shipmentId } });
  });
}

export async function closeManifest(actor: Actor, manifestId: string): Promise<void> {
  requireCan(actor, "outbound.ship");
  await getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "OPEN") throw new DomainError("manifestNotOpen");
    if ((await tx.shipment.count({ where: { manifestId } })) === 0) throw new DomainError("manifestEmpty");
    await tx.dispatchManifest.update({ where: { id: manifestId }, data: { status: "CLOSED", closedAt: new Date() } });
    await auditAs(tx, actor, { action: "manifest.close", entityType: "DispatchManifest", entityId: manifestId, warehouseId: manifest.warehouseId, before: { status: "OPEN" }, after: { status: "CLOSED" } });
  });
}

/**
 * Reopen a closed manifest that has not been handed over (a parcel is damaged, not ready, or the courier changed
 * their mind): parcels can be removed or added again, then it is closed anew.
 */
export async function reopenManifest(actor: Actor, manifestId: string): Promise<void> {
  requireCan(actor, "outbound.ship");
  await getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "CLOSED") throw new DomainError("invalidState");
    await tx.dispatchManifest.update({ where: { id: manifestId }, data: { status: "OPEN", closedAt: null } });
    await auditAs(tx, actor, { action: "manifest.reopen", entityType: "DispatchManifest", entityId: manifestId, warehouseId: manifest.warehouseId, before: { status: "CLOSED" }, after: { status: "OPEN" } });
  });
}

/** An empty manifest nobody needs can simply be deleted. */
export async function discardManifest(actor: Actor, manifestId: string): Promise<void> {
  requireCan(actor, "outbound.ship");
  await getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "OPEN") throw new DomainError("manifestNotOpen");
    if ((await tx.shipment.count({ where: { manifestId } })) > 0) throw new DomainError("manifestNotEmpty");
    await tx.dispatchManifest.delete({ where: { id: manifestId } });
    await auditAs(tx, actor, { action: "manifest.discard", entityType: "DispatchManifest", entityId: manifestId, warehouseId: manifest.warehouseId, before: { manifest: manifest.manifestNumber } });
  });
}

// ── handover ─────────────────────────────────────────────────────────────────

export interface HandOverInput {
  manifestId: string;
  /** Every AWB scanned from the parcels physically handed to the courier. */
  scannedAwbs: string[];
  driverName: string;
  vehiclePlate?: string | null;
  /** The courier's representative who signs. */
  receivedByName: string;
  /** Drawn signature as a PNG data URL. */
  signatureData?: string | null;
}

/**
 * Hand the closed manifest to the courier. The scanned parcels must be EXACTLY the manifest's parcels. Stock then
 * leaves staging (moving-average / FIFO cost), one COGS journal is booked per shipment (inventory in transit instead
 * for a store-replenishment order: the goods stay the unit's), orders become SHIPPED and
 * the ERP / marketplace are told through the outbox. All or nothing.
 */
export async function handOverManifest(actor: Actor, input: HandOverInput): Promise<{ shipments: number; units: number }> {
  requireCan(actor, "outbound.ship");
  const driverName = text(input.driverName, 120);
  const receivedByName = text(input.receivedByName, 120);
  const vehiclePlate = text(input.vehiclePlate, 40);
  if (!driverName || !receivedByName) throw new DomainError("handoverNamesRequired");
  if (!isValidSignature(input.signatureData)) throw new DomainError("signatureInvalid");

  return getDb().$transaction(async (tx) => {
    const manifest = await lockManifest(tx, input.manifestId);
    requireWarehouse(actor, manifest.warehouseId);
    if (manifest.status !== "CLOSED") throw new DomainError("manifestNotClosed");

    const shipments = await tx.shipment.findMany({
      where: { manifestId: manifest.id }, orderBy: { id: "asc" },
      include: { salesOrder: { select: { id: true, orderNumber: true, externalOrderId: true, status: true } }, packages: { include: { items: true } } },
    });
    if (shipments.length === 0) throw new DomainError("manifestEmpty");

    // Parcel check: nothing missing, nothing extra.
    const expected = new Set(shipments.map((s) => normalizeCode(s.awbNumber ?? "")));
    const scanned = new Set(input.scannedAwbs.map(normalizeCode).filter(Boolean));
    const missing = [...expected].filter((a) => !scanned.has(a));
    const extra = [...scanned].filter((a) => !expected.has(a));
    if (missing.length > 0 || extra.length > 0) {
      throw new DomainError("manifestScanMismatch", { missing: missing.slice(0, 5).join(", ") || "—", extra: extra.slice(0, 5).join(", ") || "—" });
    }
    for (const shipment of shipments) {
      if (shipment.status !== "MANIFESTED" || shipment.salesOrder.status !== "PACKED") throw new DomainError("invalidState");
    }

    // Lock order: valuation rows first (sorted), then stock balances inside postMovement.
    const groups = new Map<string, { skuId: string; batchId: string }>();
    for (const shipment of shipments) {
      for (const item of shipment.packages.flatMap((p) => p.items)) {
        const batchId = item.batchId ?? (await defaultBatchId(tx, item.skuId));
        groups.set(`${item.skuId}:${batchId}`, { skuId: item.skuId, batchId });
      }
    }
    const skuIds = [...new Set([...groups.values()].map((g) => g.skuId))].sort();
    for (const skuId of skuIds) await lockValuation(tx, manifest.warehouseId, skuId);

    const now = new Date();
    const gl = await getGlAccounts(tx);
    let units = new Prisma.Decimal(0);
    for (const shipment of shipments) {
      const order = await lockOrder(tx, shipment.salesOrderId);
      const items = shipment.packages.flatMap((p) => p.items).sort((a, b) => a.skuId.localeCompare(b.skuId) || (a.batchId ?? "").localeCompare(b.batchId ?? "") || a.id.localeCompare(b.id));
      const lineByLine = new Map<string, Prisma.Decimal>();
      let cogs = new Prisma.Decimal(0);
      // A shop restocked by its own unit: the goods stay the unit's, so their value moves to inventory in transit,
      // and the shop is told what each order line cost (`replenishment.shipped`, an event endpoints must name) so its
      // books take over exactly that value. `order.shipped` never carries a cost: every endpoint of the unit gets it.
      const internal = order.fulfilment === "STORE_REPLENISHMENT";
      const externalSkus = new Map(
        (await tx.channelListing.findMany({ where: { salesChannelId: order.salesChannelId, skuId: { in: [...new Set(items.map((i) => i.skuId))] } }, select: { skuId: true, externalSku: true } }))
          .map((l) => [l.skuId, l.externalSku]),
      );
      const shippedLines: { sku: string; qty: string; externalSku: string | null; externalLineId: string | null }[] = [];
      const costByLine = new Map<string, Prisma.Decimal>();

      for (const item of items) {
        const orderLine = order.lines.find((l) => l.id === item.salesOrderLineId);
        const sku = orderLine?.sku;
        if (!orderLine || !sku) throw new DomainError("invalidState");
        let itemCost = new Prisma.Decimal(0);
        const batchId = item.batchId ?? (await defaultBatchId(tx, item.skuId));
        // One unit at a time for serial-numbered goods; the whole quantity otherwise.
        const parts = item.serialNumberId ? [{ qty: new Prisma.Decimal(1), serialNumberId: item.serialNumberId }] : [{ qty: item.qty, serialNumberId: undefined }];
        for (const part of parts) {
          if (part.serialNumberId) {
            // Only a unit that was picked into staging can leave from there.
            const unit = await tx.serialNumber.findUnique({ where: { id: part.serialNumberId }, select: { status: true, bin: { select: { zone: { select: { type: true } } } } } });
            if (!unit || unit.status !== "ALLOCATED" || unit.bin?.zone.type !== "STAGING") throw new DomainError("shipStagingShortage");
          }
          itemCost = itemCost.add(await shipFromStaging(tx, {
            warehouseId: manifest.warehouseId, skuId: item.skuId, batchId, qty: part.qty, costingMethod: sku.costingMethod, serialNumberId: part.serialNumberId,
            shipment: { id: shipment.id, number: shipment.shipmentNumber }, actorId: actor.id, at: now,
          }));
          if (part.serialNumberId) {
            await tx.serialNumber.update({ where: { id: part.serialNumberId }, data: { status: "SHIPPED", shippedAt: now, shipmentId: shipment.id, binId: null, warehouseId: null } });
          }
        }
        cogs = cogs.add(itemCost);
        lineByLine.set(item.salesOrderLineId, (lineByLine.get(item.salesOrderLineId) ?? new Prisma.Decimal(0)).add(item.qty));
        costByLine.set(item.salesOrderLineId, (costByLine.get(item.salesOrderLineId) ?? new Prisma.Decimal(0)).add(itemCost));
        shippedLines.push({ sku: sku.code, qty: item.qty.toString(), externalSku: externalSkus.get(item.skuId) ?? null, externalLineId: orderLine.externalLineId });
      }
      // One entry per order line (lots and cartons summed), its value rounded to the cent once; the journal books the
      // sum of these, so the shop's books and the warehouse's agree to the cent.
      const replenished = [...lineByLine].map(([lineId, qty]) => {
        const line = order.lines.find((l) => l.id === lineId)!;
        const value = (costByLine.get(lineId) ?? new Prisma.Decimal(0)).toDecimalPlaces(2);
        return {
          sku: line.sku.code, externalSku: externalSkus.get(line.skuId) ?? null, externalLineId: line.externalLineId, qty: qty.toString(),
          unitCost: (costByLine.get(lineId) ?? new Prisma.Decimal(0)).div(qty).toDecimalPlaces(4).toFixed(4), cost: value.toFixed(2), value,
        };
      }).sort((a, b) => a.sku.localeCompare(b.sku));
      const transferred = replenished.reduce((s, l) => s.add(l.value), new Prisma.Decimal(0));
      for (const [lineId, qty] of lineByLine) await tx.salesOrderLine.update({ where: { id: lineId }, data: { qtyShipped: { increment: qty } } });
      const fresh = await tx.salesOrderLine.findMany({ where: { salesOrderId: order.id } });
      if (!fresh.every((l) => l.qtyShipped.gte(lineNeed(l)))) throw new DomainError("invalidState");

      await tx.package.updateMany({ where: { shipmentId: shipment.id }, data: { status: "SHIPPED" } });
      await tx.shipment.update({ where: { id: shipment.id }, data: { status: "HANDED_OVER", handedOverAt: now, shippedAt: now, pickupScheduledAt: shipment.pickupScheduledAt ?? now } });
      await tx.shipmentTrackingEvent.create({
        data: { shipmentId: shipment.id, externalEventId: `WMS-HANDOVER-${shipment.id}`, status: "HANDED_OVER", description: "Handed over to courier", location: manifest.warehouse.code, occurredAt: now, source: "WMS" },
      });
      await tx.salesOrder.update({ where: { id: order.id }, data: { status: "SHIPPED", shippedAt: now } });

      await enqueueEvent(tx, {
        aggregateType: "SalesOrder", aggregateId: order.id, eventType: "order.shipped", dedupeKey: `order.shipped:${order.id}`,
        warehouseId: manifest.warehouseId, correlationId: order.orderNumber,
        payload: {
          orderNumber: order.orderNumber, externalOrderId: order.externalOrderId, awbNumber: shipment.awbNumber, courier: manifest.courier.code,
          shipment: shipment.shipmentNumber, shippedAt: now.toISOString(), lines: shippedLines,
        },
      });
      if (internal) {
        await enqueueEvent(tx, {
          aggregateType: "SalesOrder", aggregateId: order.id, eventType: "replenishment.shipped", dedupeKey: `replenishment.shipped:${order.id}`,
          warehouseId: manifest.warehouseId, correlationId: order.orderNumber,
          payload: {
            orderNumber: order.orderNumber, channel: (await orderJournalRef(tx, order.id)).channelCode, externalOrderId: order.externalOrderId,
            awbNumber: shipment.awbNumber, courier: manifest.courier.code, shipment: shipment.shipmentNumber, shippedAt: now.toISOString(),
            total: transferred.toFixed(2),
            lines: replenished.map((l) => ({ sku: l.sku, externalSku: l.externalSku, externalLineId: l.externalLineId, qty: l.qty, unitCost: l.unitCost, cost: l.cost })),
          },
        });
      }
      const cogsTotal = cogs.toDecimalPlaces(2);
      if (internal) {
        if (transferred.gt(0)) {
          await createJournalEntry(tx, {
            type: "STORE_REPLENISHMENT", warehouseId: manifest.warehouseId, warehouseCode: manifest.warehouse.code, referenceType: "SHIPMENT", referenceId: shipment.id, referenceNo: shipment.shipmentNumber,
            description: `Stock to shop for ${order.orderNumber}`, at: now, order: await orderJournalRef(tx, order.id),
            lines: [
              { account: gl.inventoryInTransit, debit: transferred, description: `In transit ${order.externalOrderId}` },
              { account: gl.inventory, credit: transferred, description: `Stock out ${shipment.shipmentNumber}` },
            ],
          });
        }
      } else if (cogsTotal.gt(0)) {
        await createJournalEntry(tx, {
          type: "COGS", warehouseId: manifest.warehouseId, warehouseCode: manifest.warehouse.code, referenceType: "SHIPMENT", referenceId: shipment.id, referenceNo: shipment.shipmentNumber,
          description: `COGS for ${order.orderNumber}`, at: now, order: await orderJournalRef(tx, order.id),
          lines: [
            { account: gl.cogs, debit: cogsTotal, description: `Cost of ${order.orderNumber}` },
            { account: gl.inventory, credit: cogsTotal, description: `Stock out ${shipment.shipmentNumber}` },
          ],
        });
      }
      units = units.add([...lineByLine.values()].reduce((s, q) => s.add(q), new Prisma.Decimal(0)));
    }

    await tx.dispatchManifest.update({
      where: { id: manifest.id },
      data: { status: "HANDED_OVER", handedOverAt: now, handedOverById: actor.id, driverName, vehiclePlate, receivedByName, signatureData: input.signatureData || null },
    });
    await tx.laborLog.create({
      data: { userId: actor.id, warehouseId: manifest.warehouseId, activity: "SHIPPING", referenceType: "SHIPMENT", referenceId: manifest.id, startedAt: manifest.createdAt, endedAt: now, durationSeconds: Math.max(0, Math.round((now.getTime() - manifest.createdAt.getTime()) / 1000)), units: shipments.length },
    });
    await auditAs(tx, actor, {
      action: "manifest.handover", entityType: "DispatchManifest", entityId: manifest.id, warehouseId: manifest.warehouseId,
      before: { status: "CLOSED" }, after: { status: "HANDED_OVER", shipments: shipments.length, units: units.toString(), receivedBy: receivedByName, signed: !!input.signatureData },
    });
    return { shipments: shipments.length, units: units.toNumber() };
  });
}

async function defaultBatchId(tx: Tx, skuId: string): Promise<string> {
  const batch = await tx.batch.findFirst({ where: { skuId, isDefault: true }, select: { id: true } });
  if (!batch) throw new DomainError("invalidState");
  return batch.id;
}

/**
 * Take `qty` of a lot out of the staging bins (lowest bin code first) and return the value that left the books.
 * The valuation row is already locked by the caller (valuation first, balances second).
 */
async function shipFromStaging(
  tx: Tx,
  input: {
    warehouseId: string; skuId: string; batchId: string; qty: Prisma.Decimal; costingMethod: CostingMethod;
    serialNumberId?: string; shipment: { id: string; number: string }; actorId: string; at: Date;
  },
): Promise<Prisma.Decimal> {
  const balances = await tx.$queryRaw<{ binId: string; qtyOnHand: Prisma.Decimal }[]>`
    SELECT b."binId", b."qtyOnHand" FROM stock_balances b
      JOIN bins bn ON bn.id = b."binId" JOIN zones z ON z.id = bn."zoneId"
     WHERE b."warehouseId" = ${input.warehouseId}::uuid AND b."skuId" = ${input.skuId}::uuid AND b."batchId" = ${input.batchId}::uuid
       AND b.status = 'AVAILABLE' AND z.type = 'STAGING' AND b."qtyOnHand" > 0
     ORDER BY bn.code, b.id FOR UPDATE OF b`;

  let left = input.qty;
  let value = new Prisma.Decimal(0);
  for (const balance of balances) {
    if (left.lte(0)) break;
    const take = Prisma.Decimal.min(left, new Prisma.Decimal(balance.qtyOnHand));
    const issued = await valuationIssueValue(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: input.costingMethod, qty: take });
    await postMovement(tx, {
      warehouseId: input.warehouseId, binId: balance.binId, skuId: input.skuId, batchId: input.batchId, status: "AVAILABLE", qty: take.neg(), type: "SHIP",
      referenceType: "SHIPMENT", referenceId: input.shipment.id, referenceNo: input.shipment.number, performedById: input.actorId,
      serialNumberId: input.serialNumberId, unitCost: issued.unitCost, valueChange: issued.value.neg(), occurredAt: input.at, correlationId: randomUUID(),
    });
    value = value.add(issued.value);
    left = left.sub(take);
  }
  // Packed goods that are no longer in staging mean the books and the floor disagree: stop, do not invent stock.
  if (left.gt(0)) throw new DomainError("shipStagingShortage");
  return value;
}
