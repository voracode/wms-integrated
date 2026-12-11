import { Prisma, type DocumentSource } from "@/generated/prisma/client";

import { todayInDili } from "../../datetime";
import { getDb } from "../../db";
import { auditAs, DomainError, type Actor } from "../../domain";
import { createPurchaseOrder } from "../../inbound/purchase-orders";
import { brandIdFor } from "../../master-data/brands";
import { upsertListings, type ListingImportResult } from "../../master-data/listings";
import { cancelOrder, createSalesOrderTx } from "../../outbound/orders";
import { mayUseChannel, type ApiPrincipal } from "./auth";

/**
 * What the REST endpoints do. Kept apart from the route files so the same code is exercised by the integration tests
 * without HTTP. Everything an integration may change goes through the same domain services as the screens (orders,
 * purchase orders) or is a narrow, validated write of its own (SKU master data, journal and requisition acknowledgements,
 * carrier tracking) that writes an audit row marked as an API action.
 *
 * Every key belongs to one business unit, and every lookup here is made among that unit's rows: codes (SKU, supplier)
 * are unique per unit, and a document of another unit answers exactly like one that does not exist.
 */

/** A field that was not sent keeps its stored value; one sent as null is cleared. */
const keep = <T, C = T>(given: T | null | undefined, current: C | null | undefined): T | C | null => (given === undefined ? (current ?? null) : given);
const isDuplicate = (error: unknown): boolean => (error as { code?: string } | null)?.code === "P2002";
const sourceOf = (principal: ApiPrincipal): DocumentSource => (principal.system === "ERP" ? "ERP" : "API");

// ── SKUs (ERP master data) ───────────────────────────────────────────────────

export interface SkuInput {
  code: string;
  externalId: string;
  name: string;
  description?: string | null;
  categoryCode: string;
  brand?: string | null;
  baseUom?: string;
  unitsPerCase?: number | null;
  trackingType?: "NONE" | "BATCH" | "SERIAL";
  hasExpiry?: boolean;
  shelfLifeDays?: number | null;
  minRemainingShelfLifeDays?: number | null;
  allocationStrategy?: "FIFO" | "FEFO";
  costingMethod?: "MOVING_AVERAGE" | "FIFO";
  standardCost?: number;
  listPrice?: number;
  weightKg?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  temperatureClass?: "AMBIENT" | "CHILLED" | "FROZEN";
  sizeClass?: "SMALL" | "MEDIUM" | "LARGE" | "PALLET";
  status?: "ACTIVE" | "INACTIVE" | "DISCONTINUED";
  barcodes?: { barcode: string; packQty?: number; isPrimary?: boolean }[];
}

/** Create or update a SKU of the key's unit by code. SKUs entered in the WMS itself are never overwritten by an integration. */
export async function upsertSku(actor: Actor, principal: ApiPrincipal, input: SkuInput): Promise<{ id: string; code: string; created: boolean }> {
  const source = sourceOf(principal);
  const businessUnitId = principal.businessUnitId;
  try {
    return await getDb().$transaction(async (tx) => {
      // A group-wide category, or one of the key's unit.
      const category = await tx.skuCategory.findFirst({ where: { code: input.categoryCode, isActive: true, OR: [{ businessUnitId: null }, { businessUnitId }] }, select: { id: true } });
      if (!category) throw new DomainError("categoryUnknown");
      const existing = await tx.sku.findUnique({ where: { businessUnitId_code: { businessUnitId, code: input.code } } });
      const brand = keep(input.brand, existing?.brand);

      // Fields that decide how stock of the SKU is held cannot change under existing stock.
      const fixed = existing
        ? ([["trackingType", input.trackingType, existing.trackingType], ["hasExpiry", input.hasExpiry, existing.hasExpiry], ["baseUom", input.baseUom, existing.baseUom], ["costingMethod", input.costingMethod, existing.costingMethod]] as const)
        : [];
      for (const [field, given, current] of fixed) if (given !== undefined && given !== current) throw new DomainError("skuImmutableField", { field });
      if (existing && existing.source === "MANUAL") throw new DomainError("skuManagedLocally");
      if (existing && (existing.source !== source || existing.externalId !== input.externalId)) throw new DomainError("skuDuplicate");

      const data = {
        name: input.name,
        description: keep(input.description, existing?.description),
        categoryId: category.id,
        brand,
        brandId: await brandIdFor(tx, businessUnitId, brand),
        unitsPerCase: keep(input.unitsPerCase, existing?.unitsPerCase),
        shelfLifeDays: keep(input.shelfLifeDays, existing?.shelfLifeDays),
        minRemainingShelfLifeDays: keep(input.minRemainingShelfLifeDays, existing?.minRemainingShelfLifeDays),
        allocationStrategy: input.allocationStrategy ?? existing?.allocationStrategy ?? "FIFO",
        standardCost: new Prisma.Decimal(input.standardCost ?? existing?.standardCost ?? 0),
        listPrice: new Prisma.Decimal(input.listPrice ?? existing?.listPrice ?? 0),
        weightKg: keep(input.weightKg, existing?.weightKg),
        lengthCm: keep(input.lengthCm, existing?.lengthCm),
        widthCm: keep(input.widthCm, existing?.widthCm),
        heightCm: keep(input.heightCm, existing?.heightCm),
        temperatureClass: input.temperatureClass ?? existing?.temperatureClass ?? "AMBIENT",
        sizeClass: input.sizeClass ?? existing?.sizeClass ?? "SMALL",
        status: input.status ?? existing?.status ?? "ACTIVE",
      } as const;

      const sku = existing
        ? await tx.sku.update({ where: { id: existing.id }, data })
        : await tx.sku.create({
            data: {
              ...data,
              code: input.code,
              businessUnitId,
              source,
              externalId: input.externalId,
              baseUom: input.baseUom ?? "EA",
              trackingType: input.trackingType ?? "NONE",
              hasExpiry: input.hasExpiry ?? (input.shelfLifeDays != null),
              costingMethod: input.costingMethod ?? "MOVING_AVERAGE",
            },
          });
      if (!existing) await tx.batch.create({ data: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true, notes: "System batch for untracked stock" } });

      for (const [index, barcode] of (input.barcodes ?? []).entries()) {
        const taken = await tx.skuBarcode.findUnique({ where: { businessUnitId_barcode: { businessUnitId, barcode: barcode.barcode } } });
        if (taken && taken.skuId !== sku.id) throw new DomainError("barcodeTaken", { barcode: barcode.barcode });
        const hasPrimary = (await tx.skuBarcode.count({ where: { skuId: sku.id, isPrimary: true } })) > 0;
        const fields = { packQty: barcode.packQty ?? taken?.packQty ?? 1, isPrimary: barcode.isPrimary ?? (taken ? taken.isPrimary : !hasPrimary && index === 0) };
        if (taken) await tx.skuBarcode.update({ where: { id: taken.id }, data: fields });
        else await tx.skuBarcode.create({ data: { skuId: sku.id, barcode: barcode.barcode, ...fields } });
      }
      await auditAs(tx, actor, { action: existing ? "sku.api_update" : "sku.api_create", entityType: "Sku", entityId: sku.id, after: { code: sku.code, source, externalId: input.externalId } });
      return { id: sku.id, code: sku.code, created: !existing };
    });
  } catch (error) {
    if (isDuplicate(error)) throw new DomainError("skuDuplicate");
    throw error;
  }
}

// ── purchase orders (ERP) ────────────────────────────────────────────────────

export interface ApiPurchaseOrderInput {
  externalId: string;
  supplierCode: string;
  warehouseCode: string;
  expectedDate?: string | null;
  notes?: string | null;
  release?: boolean;
  lines: { skuCode: string; qty: number; unitCost: string }[];
}

export async function createPurchaseOrderFromApi(actor: Actor, principal: ApiPrincipal, input: ApiPurchaseOrderInput): Promise<{ id: string; poNumber: string }> {
  const db = getDb();
  const [supplier, warehouse] = await Promise.all([
    db.supplier.findFirst({ where: { code: input.supplierCode, businessUnitId: principal.businessUnitId, isActive: true }, select: { id: true } }),
    db.warehouse.findFirst({ where: { code: input.warehouseCode, businessUnitId: principal.businessUnitId, isActive: true }, select: { id: true } }),
  ]);
  if (!supplier) throw new DomainError("invalidSupplier");
  if (!warehouse) throw new DomainError("warehouseRequired");
  const skus = await db.sku.findMany({ where: { code: { in: input.lines.map((l) => l.skuCode) }, businessUnitId: principal.businessUnitId }, select: { id: true, code: true } });
  const byCode = new Map(skus.map((s) => [s.code, s.id]));
  if (input.lines.some((l) => !byCode.has(l.skuCode))) throw new DomainError("unknownCode");
  try {
    return await createPurchaseOrder(actor, {
      supplierId: supplier.id, warehouseId: warehouse.id, expectedDate: input.expectedDate ? new Date(`${input.expectedDate}T00:00:00.000Z`) : null,
      notes: input.notes ?? null, release: input.release ?? true, source: sourceOf(principal), externalId: input.externalId,
      lines: input.lines.map((l) => ({ skuId: byCode.get(l.skuCode)!, qty: l.qty, unitCost: l.unitCost })),
    });
  } catch (error) {
    if (isDuplicate(error)) throw new DomainError("poDuplicate", { number: "—" });
    throw error;
  }
}

// ── sales orders (marketplace) ───────────────────────────────────────────────

export interface ApiOrderInput {
  channel: string;
  externalOrderId: string;
  warehouse?: string;
  orderedAt?: string;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  customer: { name: string; email?: string | null; phone?: string | null };
  shipTo: { name: string; phone?: string | null; line1: string; line2?: string | null; city?: string | null; municipality?: string | null; postalCode?: string | null; country?: string };
  shippingMethod?: string | null;
  shippingFee?: number;
  notes?: string | null;
  lines: { sku: string; qty: number; unitPrice?: number; externalLineId?: string }[];
}

/** Resolve the channel's own SKU code (its listing) or the WMS code of a SKU of the channel's unit to a SKU id. */
async function resolveOrderSkus(channelId: string, businessUnitId: string, codes: string[]): Promise<Map<string, string>> {
  const db = getDb();
  const listings = await db.channelListing.findMany({ where: { salesChannelId: channelId, externalSku: { in: codes }, isActive: true }, select: { externalSku: true, skuId: true } });
  const resolved = new Map(listings.map((l) => [l.externalSku, l.skuId]));
  const rest = codes.filter((c) => !resolved.has(c));
  if (rest.length > 0) for (const sku of await db.sku.findMany({ where: { code: { in: rest }, businessUnitId }, select: { id: true, code: true } })) resolved.set(sku.code, sku.id);
  return resolved;
}

export async function createOrderFromApi(actor: Actor, principal: ApiPrincipal, input: ApiOrderInput): Promise<{ id: string; orderNumber: string; status: string; allocated: boolean }> {
  const db = getDb();
  if (!mayUseChannel(principal, input.channel)) throw new DomainError("forbidden");
  // The order date drives the SLA clock and the order-number year, so a channel cannot back- or forward-date it freely.
  if (input.orderedAt) {
    const at = new Date(input.orderedAt).getTime();
    if (at > Date.now() + 5 * 60_000 || at < Date.now() - 30 * 86_400_000) throw new DomainError("orderDateInvalid");
  }
  const businessUnitId = principal.businessUnitId;
  const channel = await db.salesChannel.findFirst({ where: { code: input.channel, businessUnitId, isActive: true }, select: { id: true } });
  if (!channel) throw new DomainError("channelRequired");
  const warehouse = await unitWarehouse(businessUnitId, input.warehouse);
  if (!warehouse) throw new DomainError("warehouseRequired");

  const skuIds = await resolveOrderSkus(channel.id, businessUnitId, [...new Set(input.lines.map((l) => l.sku))]);
  if (input.lines.some((l) => !skuIds.has(l.sku))) throw new DomainError("skuNotOrderable");

  try {
    return await db.$transaction(async (tx) => {
      const created = await createSalesOrderTx(
        tx,
        {
          salesChannelId: channel.id, externalOrderId: input.externalOrderId, warehouseId: warehouse.id, priority: input.priority ?? "NORMAL",
          orderedAt: input.orderedAt ? new Date(input.orderedAt) : undefined,
          customerName: input.customer.name, customerEmail: input.customer.email, customerPhone: input.customer.phone,
          shipToName: input.shipTo.name, shipToPhone: input.shipTo.phone, shipToLine1: input.shipTo.line1, shipToLine2: input.shipTo.line2,
          shipToCity: input.shipTo.city, shipToMunicipality: input.shipTo.municipality, shipToPostalCode: input.shipTo.postalCode, shipToCountry: input.shipTo.country,
          shippingMethod: input.shippingMethod, shippingFee: input.shippingFee, notes: input.notes,
          lines: input.lines.map((l) => ({ skuId: skuIds.get(l.sku)!, qty: l.qty, unitPrice: l.unitPrice, externalLineId: l.externalLineId })),
          allocate: true,
        },
        actor,
      );
      const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: created.id }, select: { status: true } });
      return { id: created.id, orderNumber: created.orderNumber, status: order.status, allocated: created.allocated };
    });
  } catch (error) {
    if (isDuplicate(error)) throw new DomainError("orderDuplicate");
    throw error;
  }
}

/** The warehouse of the key's unit named by `code`, or (none named) the unit's first active warehouse by code. */
function unitWarehouse(businessUnitId: string, code: string | undefined) {
  return getDb().warehouse.findFirst({ where: { businessUnitId, isActive: true, ...(code ? { code } : {}) }, orderBy: { code: "asc" }, select: { id: true } });
}

async function findOrder(principal: ApiPrincipal, channelCode: string, externalOrderId: string) {
  const order = await getDb().salesOrder.findFirst({ where: { externalOrderId, salesChannel: { code: channelCode, businessUnitId: principal.businessUnitId } }, select: { id: true } });
  if (!order) throw new DomainError("notFound");
  return order;
}

export async function getOrderForApi(principal: ApiPrincipal, channelCode: string, externalOrderId: string) {
  // A channel this key may not use looks exactly like an order that does not exist.
  if (!mayUseChannel(principal, channelCode)) throw new DomainError("notFound");
  const { id } = await findOrder(principal, channelCode, externalOrderId);
  const order = await getDb().salesOrder.findUniqueOrThrow({
    where: { id },
    include: {
      salesChannel: { select: { code: true } },
      lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true } } } },
      shipments: { include: { courier: { select: { code: true } } }, orderBy: { createdAt: "asc" } },
    },
  });
  return {
    orderNumber: order.orderNumber, channel: order.salesChannel.code, externalOrderId: order.externalOrderId, status: order.status, priority: order.priority,
    orderedAt: order.orderedAt.toISOString(), slaDueAt: order.slaDueAt.toISOString(), shippedAt: order.shippedAt?.toISOString() ?? null, deliveredAt: order.deliveredAt?.toISOString() ?? null,
    total: order.totalAmount.toFixed(2), currency: order.currency,
    lines: order.lines.map((l) => ({ lineNo: l.lineNo, sku: l.sku.code, externalLineId: l.externalLineId, ordered: l.qtyOrdered.toString(), allocated: l.qtyAllocated.toString(), picked: l.qtyPicked.toString(), packed: l.qtyPacked.toString(), shipped: l.qtyShipped.toString(), cancelled: l.qtyCancelled.toString() })),
    shipments: order.shipments.map((s) => ({ shipmentNumber: s.shipmentNumber, status: s.status, courier: s.courier.code, awbNumber: s.awbNumber, handedOverAt: s.handedOverAt?.toISOString() ?? null, deliveredAt: s.deliveredAt?.toISOString() ?? null })),
  };
}

export async function cancelOrderFromApi(actor: Actor, principal: ApiPrincipal, channelCode: string, externalOrderId: string, reason: string): Promise<{ orderNumber: string; status: string }> {
  if (!mayUseChannel(principal, channelCode)) throw new DomainError("notFound");
  const { id } = await findOrder(principal, channelCode, externalOrderId);
  await cancelOrder(actor, id, reason);
  const order = await getDb().salesOrder.findUniqueOrThrow({ where: { id }, select: { orderNumber: true, status: true } });
  return order;
}

// ── available to promise (marketplace) ───────────────────────────────────────

export interface AtpRow {
  sku: string;
  externalSku: string | null;
  /** null for a key limited to channels. */
  onHand: string | null;
  available: string | null;
  atp: string;
}

/**
 * Stock a channel may sell: the units the allocator could actually reserve (available status, active storage/picking bins,
 * lots that are available and not expired) minus what is already reserved, scaled by the channel's share (`atpSharePercent`)
 * and rounded DOWN to whole units — never promise a unit the shelf cannot supply.
 */
export async function availableToPromise(options: { principal: ApiPrincipal; channelCode?: string; warehouseCode?: string; skuCodes?: string[]; cursor?: string; limit: number }): Promise<{ items: AtpRow[]; nextCursor: string | null }> {
  const db = getDb();
  const restricted = options.principal.channels.length > 0;
  // A key limited to channels always asks AS one of them (its only channel when it has just one).
  const channelCode = options.channelCode ?? (options.principal.channels.length === 1 ? options.principal.channels[0] : undefined);
  if (restricted && !channelCode) throw new DomainError("channelRequired");
  if (channelCode && !mayUseChannel(options.principal, channelCode)) throw new DomainError("forbidden");
  const businessUnitId = options.principal.businessUnitId;
  const channel = channelCode ? await db.salesChannel.findFirst({ where: { code: channelCode, businessUnitId, isActive: true }, select: { id: true, atpSharePercent: true } }) : null;
  if (channelCode && !channel) throw new DomainError("channelRequired");
  // The same warehouse an order would be taken from (orders default to the unit's first active warehouse by code).
  const warehouse = await unitWarehouse(businessUnitId, options.warehouseCode);
  if (!warehouse) throw new DomainError("warehouseRequired");
  const share = channel ? Number(channel.atpSharePercent) : 100;
  const today = todayInDili();

  const rows = await db.$queryRaw<{ code: string; externalSku: string | null; onHand: Prisma.Decimal; available: Prisma.Decimal }[]>`
    SELECT s.code, ${channel ? Prisma.sql`cl."externalSku"` : Prisma.sql`NULL::text`} AS "externalSku",
           COALESCE(SUM(b."qtyOnHand"), 0) AS "onHand", COALESCE(SUM(b."qtyOnHand" - b."qtyAllocated"), 0) AS available
      FROM skus s
      ${channel ? Prisma.sql`JOIN channel_listings cl ON cl."skuId" = s.id AND cl."salesChannelId" = ${channel.id}::uuid AND cl."isActive"` : Prisma.empty}
      LEFT JOIN stock_balances b ON b."skuId" = s.id AND b.status = 'AVAILABLE' AND b."warehouseId" = ${warehouse.id}::uuid
        AND EXISTS (SELECT 1 FROM bins bn JOIN zones z ON z.id = bn."zoneId" JOIN warehouses w ON w.id = bn."warehouseId"
                     WHERE bn.id = b."binId" AND bn.status = 'ACTIVE' AND z."isActive" AND z.type IN ('STORAGE', 'PICKING') AND w."isActive")
        AND EXISTS (SELECT 1 FROM batches ba WHERE ba.id = b."batchId" AND ba.status = 'AVAILABLE' AND (ba."expiryDate" IS NULL OR ba."expiryDate" >= ${today}::date + COALESCE(s."minRemainingShelfLifeDays", 0)))
     WHERE s.status = 'ACTIVE' AND s."businessUnitId" = ${businessUnitId}::uuid
       ${options.skuCodes?.length ? Prisma.sql`AND ${channel ? Prisma.sql`cl."externalSku"` : Prisma.sql`s.code`} = ANY(${options.skuCodes}::text[])` : Prisma.empty}
       ${options.cursor ? Prisma.sql`AND s.code > ${options.cursor}` : Prisma.empty}
     GROUP BY s.code${channel ? Prisma.sql`, cl."externalSku"` : Prisma.empty}
     ORDER BY s.code
     LIMIT ${options.limit + 1}::int`;

  const page = rows.slice(0, options.limit);
  return {
    items: page.map((r) => {
      const available = Math.max(0, Number(r.available));
      // A channel sees only what it may sell; the warehouse totals (which would reveal the other channels' shares) go to unrestricted keys.
      return {
        sku: r.code, externalSku: r.externalSku,
        onHand: restricted ? null : new Prisma.Decimal(r.onHand).toString(), available: restricted ? null : new Prisma.Decimal(available).toString(),
        atp: String(Math.floor((available * share) / 100 + 1e-9)),
      };
    }),
    nextCursor: rows.length > options.limit ? page[page.length - 1]!.code : null,
  };
}

// ── shipments: carrier booking and tracking (TMS) ────────────────────────────

async function lockShipment(tx: Prisma.TransactionClient, principal: ApiPrincipal, awb: string) {
  const found = await tx.shipment.findFirst({ where: { awbNumber: { equals: awb.trim(), mode: "insensitive" }, warehouse: { businessUnitId: principal.businessUnitId } }, select: { id: true, salesOrder: { select: { salesChannel: { select: { code: true } } } } } });
  // A parcel of a channel this key may not use looks exactly like an unknown one.
  if (!found || !mayUseChannel(principal, found.salesOrder.salesChannel.code)) throw new DomainError("awbUnknown");
  await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${found.id}::uuid FOR UPDATE`;
  return tx.shipment.findUniqueOrThrow({ where: { id: found.id }, include: { courier: { select: { code: true } } } });
}

export async function getShipmentForApi(principal: ApiPrincipal, awb: string) {
  const shipment = await getDb().shipment.findFirst({
    where: { awbNumber: { equals: awb.trim(), mode: "insensitive" }, warehouse: { businessUnitId: principal.businessUnitId } },
    include: { courier: { select: { code: true } }, salesOrder: { select: { orderNumber: true, externalOrderId: true, salesChannel: { select: { code: true } } } }, trackingEvents: { orderBy: [{ occurredAt: "asc" }, { id: "asc" }] } },
  });
  // A parcel of a channel this key may not use looks exactly like an unknown one.
  if (!shipment || !mayUseChannel(principal, shipment.salesOrder.salesChannel.code)) throw new DomainError("awbUnknown");
  return {
    shipmentNumber: shipment.shipmentNumber, awbNumber: shipment.awbNumber, status: shipment.status, courier: shipment.courier.code, serviceLevel: shipment.serviceLevel,
    order: { orderNumber: shipment.salesOrder.orderNumber, externalOrderId: shipment.salesOrder.externalOrderId, channel: shipment.salesOrder.salesChannel.code },
    weightKg: shipment.weightKg?.toString() ?? null, tmsBookingRef: shipment.tmsBookingRef, labelUrl: shipment.labelUrl,
    handedOverAt: shipment.handedOverAt?.toISOString() ?? null, deliveredAt: shipment.deliveredAt?.toISOString() ?? null,
    events: shipment.trackingEvents.map((e) => ({ externalEventId: e.externalEventId, status: e.status, description: e.description, location: e.location, occurredAt: e.occurredAt.toISOString(), source: e.source })),
  };
}

export interface BookingInput {
  bookingRef: string;
  labelUrl?: string | null;
  shippingCost?: number;
  serviceLevel?: string | null;
  pickupScheduledAt?: string | null;
}

export async function recordBooking(actor: Actor, principal: ApiPrincipal, awb: string, input: BookingInput): Promise<{ shipmentNumber: string; tmsBookingRef: string }> {
  return getDb().$transaction(async (tx) => {
    const shipment = await lockShipment(tx, principal, awb);
    if (shipment.status === "CANCELLED" || shipment.status === "DELIVERED" || shipment.status === "RETURNED") throw new DomainError("invalidState");
    if (shipment.tmsBookingRef && shipment.tmsBookingRef !== input.bookingRef) throw new DomainError("bookingDuplicate");
    await tx.shipment.update({
      where: { id: shipment.id },
      data: {
        tmsBookingRef: input.bookingRef, serviceLevel: input.serviceLevel ?? shipment.serviceLevel, pickupScheduledAt: input.pickupScheduledAt ? new Date(input.pickupScheduledAt) : shipment.pickupScheduledAt,
        shippingCost: input.shippingCost !== undefined ? new Prisma.Decimal(input.shippingCost) : shipment.shippingCost,
        ...(input.labelUrl ? { labelUrl: input.labelUrl } : {}),
      },
    });
    await auditAs(tx, actor, { action: "shipment.api_booking", entityType: "Shipment", entityId: shipment.id, warehouseId: shipment.warehouseId, after: { bookingRef: input.bookingRef, courier: shipment.courier.code } });
    return { shipmentNumber: shipment.shipmentNumber, tmsBookingRef: input.bookingRef };
  });
}

export type TrackingStatus = "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "FAILED_DELIVERY" | "RETURNED";
/** How far along the journey a status is; a shipment only ever moves forward (events can arrive out of order). */
const RANK: Record<string, number> = { PENDING: 0, LABEL_CREATED: 0, MANIFESTED: 0, HANDED_OVER: 1, IN_TRANSIT: 2, OUT_FOR_DELIVERY: 3, FAILED_DELIVERY: 3, DELIVERED: 4, RETURNED: 4 };
const TRACKING_STATUSES = new Set(["IN_TRANSIT", "OUT_FOR_DELIVERY", "FAILED_DELIVERY", "DELIVERED", "RETURNED"]);

export interface TrackingInput {
  events: { externalEventId: string; status: TrackingStatus; description?: string | null; location?: string | null; occurredAt: string }[];
  podSignedBy?: string | null;
  podUrl?: string | null;
}

/** Record carrier events (idempotent per external event id) and move the shipment — and its order — forward. */
export async function recordTracking(actor: Actor, principal: ApiPrincipal, awb: string, input: TrackingInput): Promise<{ accepted: number; duplicates: number; status: string }> {
  return getDb().$transaction(async (tx) => {
    const shipment = await lockShipment(tx, principal, awb);
    // Only a parcel the courier has received can be tracked: unknown statuses (CANCELLED) and earlier ones are refused.
    if (!((RANK[shipment.status] ?? -1) >= RANK.HANDED_OVER!)) throw new DomainError("shipmentNotHandedOver");
    // Carrier clocks are not ours, but a date far in the future is a mistake.
    if (input.events.some((e) => new Date(e.occurredAt).getTime() > Date.now() + 24 * 3_600_000)) throw new DomainError("trackingDateInvalid");

    const created = await tx.shipmentTrackingEvent.createMany({
      data: input.events.map((e) => ({ shipmentId: shipment.id, externalEventId: e.externalEventId, status: e.status, description: e.description ?? null, location: e.location ?? null, occurredAt: new Date(e.occurredAt), source: "TMS" })),
      skipDuplicates: true,
    });

    // The status is the LATEST event the carrier reported (by its own time; ties go to the further-along status), so
    // events arriving out of order or in several batches settle on the same answer, a failed attempt followed by a new
    // delivery run is honoured, and a delivered or returned parcel never goes back.
    const all = await tx.shipmentTrackingEvent.findMany({ where: { shipmentId: shipment.id, status: { in: [...TRACKING_STATUSES] } }, select: { status: true, occurredAt: true } });
    const latest = all.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0))[0];
    let status = shipment.status as string;
    let deliveredAt: Date | null = null;
    const terminal = (RANK[shipment.status] ?? 0) >= RANK.DELIVERED!;
    if (latest && !terminal) {
      status = latest.status;
      if (status === "DELIVERED") deliveredAt = latest.occurredAt;
    }    if (status !== shipment.status) {
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          status: status as TrackingStatus,
          ...(deliveredAt ? { deliveredAt, podAt: deliveredAt, podSignedBy: input.podSignedBy ?? null, podUrl: input.podUrl ?? null } : {}),
        },
      });
      if (status === "DELIVERED") {
        await tx.salesOrder.updateMany({ where: { id: shipment.salesOrderId, status: "SHIPPED" }, data: { status: "DELIVERED", deliveredAt } });
      }
    }
    await auditAs(tx, actor, { action: "shipment.api_tracking", entityType: "Shipment", entityId: shipment.id, warehouseId: shipment.warehouseId, after: { accepted: created.count, status } });
    return { accepted: created.count, duplicates: input.events.length - created.count, status };
  });
}

// ── journals and requisitions (accounting / ERP acknowledgements) ────────────

export async function acknowledgeJournal(actor: Actor, principal: ApiPrincipal, entryNumber: string, input: { status: "POSTED" | "FAILED"; externalJournalId?: string | null; failureReason?: string | null }): Promise<{ entryNumber: string; status: string }> {
  return getDb().$transaction(async (tx) => {
    const found = await tx.journalEntry.findFirst({ where: { entryNumber, businessUnitId: principal.businessUnitId }, select: { id: true } });
    if (!found) throw new DomainError("notFound");
    await tx.$queryRaw`SELECT 1 FROM journal_entries WHERE id = ${found.id}::uuid FOR UPDATE`;
    const entry = await tx.journalEntry.findUniqueOrThrow({ where: { id: found.id } });

    if (entry.status === "POSTED") {
      // Acknowledging again with the same reference is harmless; anything else would rewrite history.
      if (input.status === "POSTED" && (input.externalJournalId ?? null) === entry.externalJournalId) return { entryNumber, status: "POSTED" };
      throw new DomainError("invalidState");
    }
    if (input.status === "POSTED" && !input.externalJournalId) throw new DomainError("journalReferenceRequired");
    await tx.journalEntry.update({
      where: { id: entry.id },
      data: input.status === "POSTED"
        ? { status: "POSTED", postedAt: new Date(), externalJournalId: input.externalJournalId, failureReason: null }
        : { status: "FAILED", failureReason: (input.failureReason ?? "Rejected by the accounting system").slice(0, 500) },
    });
    await auditAs(tx, actor, { action: "journal.api_ack", entityType: "JournalEntry", entityId: entry.id, warehouseId: entry.warehouseId, after: { entryNumber, status: input.status, externalJournalId: input.externalJournalId ?? null } });
    return { entryNumber, status: input.status };
  });
}

export async function acknowledgeRequisition(actor: Actor, principal: ApiPrincipal, prNumber: string, externalRef: string): Promise<{ prNumber: string; status: string }> {
  return getDb().$transaction(async (tx) => {
    const found = await tx.purchaseRequisition.findFirst({ where: { prNumber, warehouse: { businessUnitId: principal.businessUnitId } }, select: { id: true } });
    if (!found) throw new DomainError("notFound");
    await tx.$queryRaw`SELECT 1 FROM purchase_requisitions WHERE id = ${found.id}::uuid FOR UPDATE`;
    const pr = await tx.purchaseRequisition.findUniqueOrThrow({ where: { id: found.id } });
    if (pr.status !== "APPROVED" && pr.status !== "SENT_TO_ERP") throw new DomainError("invalidState");
    if (pr.externalRef && pr.externalRef !== externalRef) throw new DomainError("requisitionReferenceSet");
    await tx.purchaseRequisition.update({ where: { id: pr.id }, data: { status: "SENT_TO_ERP", externalRef, sentToErpAt: pr.sentToErpAt ?? new Date() } });
    await auditAs(tx, actor, { action: "requisition.api_ack", entityType: "PurchaseRequisition", entityId: pr.id, warehouseId: pr.warehouseId, after: { prNumber, externalRef } });
    return { prNumber, status: "SENT_TO_ERP" };
  });
}

// ── channel listings (a storefront maps its variants to the unit's SKUs) ───────

export async function upsertListingsFromApi(
  actor: Actor,
  principal: ApiPrincipal,
  body: { channel: string; listings: { externalSku: string; sku: string; externalListingId?: string | null; active?: boolean }[] },
): Promise<{ channel: string } & ListingImportResult> {
  if (!mayUseChannel(principal, body.channel)) throw new DomainError("forbidden");
  const channel = await getDb().salesChannel.findFirst({ where: { code: body.channel, businessUnitId: principal.businessUnitId }, select: { id: true } });
  if (!channel) throw new DomainError("notFound");
  const rows = body.listings.map((l) => ({ externalSku: l.externalSku, skuCode: l.sku, externalListingId: l.externalListingId ?? null, active: l.active }));
  return { channel: body.channel, ...(await upsertListings(actor, channel.id, rows, "API")) };
}