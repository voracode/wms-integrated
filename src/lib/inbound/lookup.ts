import type { Bin, Sku, Zone } from "@/generated/prisma/client";

import type { Tx } from "../db";

type Client = Pick<Tx, "skuBarcode" | "sku" | "bin">;

export interface ResolvedSku {
  sku: Sku;
  /** Base units one scan represents (the case size for a case barcode). */
  packQty: number;
}

/**
 * Resolve whatever a scanner (or a keyboard) produced to a SKU: first an exact
 * barcode match (any symbology, including case barcodes), then the SKU code
 * typed by hand. Returns null when nothing matches.
 *
 * Codes and barcodes are unique per business unit, so the lookup is made among
 * the SKUs of the unit that owns `warehouseId` (the warehouse being worked in).
 */
export async function resolveSkuCode(client: Client, warehouseId: string, raw: string): Promise<ResolvedSku | null> {
  const code = raw.trim();
  if (!code || code.length > 80) return null;
  const ofUnit = { businessUnit: { warehouses: { some: { id: warehouseId } } } };

  const barcode = await client.skuBarcode.findFirst({ where: { barcode: code, ...ofUnit }, include: { sku: true } });
  if (barcode) return { sku: barcode.sku, packQty: barcode.packQty };

  const sku = await client.sku.findFirst({ where: { code: { equals: code, mode: "insensitive" }, ...ofUnit } });
  return sku ? { sku, packQty: 1 } : null;
}

/** Resolve a bin label scan (barcode) or a typed bin code inside one warehouse. */
export async function resolveBin(client: Client, warehouseId: string, raw: string): Promise<(Bin & { zone: Zone }) | null> {
  const code = raw.trim();
  if (!code || code.length > 80) return null;
  return client.bin.findFirst({
    where: { warehouseId, OR: [{ barcode: code }, { code: { equals: code, mode: "insensitive" } }] },
    include: { zone: true },
  });
}
