"use server";

import { getDb } from "@/lib/db";
import { can } from "@/lib/rbac/permissions";
import { getSession } from "@/lib/rbac/guards";
import { unitWhere } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

export type SearchHitType = "sku" | "purchaseOrder" | "salesOrder" | "shipment";

export interface SearchHit {
  type: SearchHitType;
  id: string;
  title: string;
  subtitle: string;
  href: string;
  /** Prisma enum value, rendered with the shared status badge. */
  status?: string;
}

export interface SearchResponse {
  query: string;
  hits: SearchHit[];
}

const MIN_CHARS = 2;
const MAX_CHARS = 64;
const PER_TYPE = 5;

/**
 * Global search over SKU / PO / order / AWB. Each entity type is searched only if
 * the caller's role may view it, and documents are limited to the warehouses in
 * the caller's current scope.
 */
export async function searchAction(rawQuery: string): Promise<SearchResponse> {
  const query = rawQuery.trim().slice(0, MAX_CHARS);
  const session = await getSession();
  // Someone who still has to replace a temporary password gets no business data, whatever path they post from.
  if (!session || session.user.mustChangePassword || query.length < MIN_CHARS) return { query, hits: [] };

  const role = session.user.role;
  const { ids: warehouseIds } = await getWarehouseScope();
  const db = getDb();
  const like = { contains: query, mode: "insensitive" as const };

  const [skus, purchaseOrders, salesOrders, shipments] = await Promise.all([
    can(role, "inventory.view")
      ? db.sku.findMany({
          where: { ...(await unitWhere()), OR: [{ code: like }, { name: like }, { barcodes: { some: { barcode: { contains: query } } } }] },
          select: { id: true, code: true, name: true, status: true },
          orderBy: { code: "asc" },
          take: PER_TYPE,
        })
      : [],
    can(role, "inbound.view")
      ? db.purchaseOrder.findMany({
          where: {
            warehouseId: { in: warehouseIds },
            OR: [{ poNumber: like }, { externalId: like }, { supplier: { name: like } }],
          },
          select: { id: true, poNumber: true, status: true, supplier: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
          take: PER_TYPE,
        })
      : [],
    can(role, "outbound.view")
      ? db.salesOrder.findMany({
          where: {
            warehouseId: { in: warehouseIds },
            OR: [{ orderNumber: like }, { externalOrderId: like }, { customerName: like }],
          },
          select: { id: true, orderNumber: true, status: true, customerName: true, externalOrderId: true },
          orderBy: { orderedAt: "desc" },
          take: PER_TYPE,
        })
      : [],
    // Shipment pages need outbound.ship, so a role that cannot open them must not see them listed.
    can(role, "outbound.ship")
      ? db.shipment.findMany({
          where: { warehouseId: { in: warehouseIds }, OR: [{ awbNumber: like }, { shipmentNumber: like }] },
          select: { id: true, awbNumber: true, shipmentNumber: true, status: true, courier: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
          take: PER_TYPE,
        })
      : [],
  ]);

  const skuHref = (code: string) =>
    can(role, "masterdata.view")
      ? `/master-data/skus?q=${encodeURIComponent(code)}`
      : `/inventory?q=${encodeURIComponent(code)}`;

  const hits: SearchHit[] = [
    ...skus.map((s) => ({ type: "sku" as const, id: s.id, title: s.code, subtitle: s.name, href: skuHref(s.code), status: s.status })),
    ...purchaseOrders.map((p) => ({
      type: "purchaseOrder" as const, id: p.id, title: p.poNumber, subtitle: p.supplier.name,
      href: `/inbound/purchase-orders/${p.id}`, status: p.status,
    })),
    ...salesOrders.map((o) => ({
      type: "salesOrder" as const, id: o.id, title: o.orderNumber, subtitle: `${o.customerName} · ${o.externalOrderId}`,
      href: `/outbound/orders/${o.id}`, status: o.status,
    })),
    ...shipments.map((s) => ({
      type: "shipment" as const, id: s.id, title: s.awbNumber ?? s.shipmentNumber, subtitle: s.courier.name,
      href: `/outbound/shipping/${s.id}`, status: s.status,
    })),
  ];
  return { query, hits };
}
