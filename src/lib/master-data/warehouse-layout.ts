import type { SizeClass, TemperatureClass, ZoneType } from "@/generated/prisma/client";

import type { Tx } from "../db";

interface ZoneTemplate {
  code: string;
  name: string;
  type: ZoneType;
  temperature: TemperatureClass;
  /** Bins created inside this zone. */
  bins: { code: string; size: SizeClass }[];
}

/**
 * The minimum a warehouse needs to receive, hold, and ship goods. Storage racks
 * are added afterwards with the bin generator, because they differ per site.
 */
export const STANDARD_ZONES: readonly ZoneTemplate[] = [
  { code: "RCV", name: "Receiving dock", type: "RECEIVING", temperature: "AMBIENT", bins: [{ code: "RCV-01", size: "PALLET" }] },
  { code: "AMB", name: "Ambient storage", type: "STORAGE", temperature: "AMBIENT", bins: [] },
  { code: "QRN", name: "Quarantine", type: "QUARANTINE", temperature: "AMBIENT", bins: [{ code: "QRN-01", size: "MEDIUM" }] },
  { code: "DMG", name: "Damaged goods", type: "DAMAGED", temperature: "AMBIENT", bins: [{ code: "DMG-01", size: "MEDIUM" }] },
  { code: "RTN", name: "Returns", type: "RETURNS", temperature: "AMBIENT", bins: [{ code: "RTN-01", size: "MEDIUM" }] },
  { code: "STG", name: "Outbound staging", type: "STAGING", temperature: "AMBIENT", bins: [{ code: "STG-01", size: "PALLET" }] },
  { code: "SHP", name: "Shipping dock", type: "SHIPPING", temperature: "AMBIENT", bins: [{ code: "SHP-01", size: "PALLET" }] },
];

/** Create the standard zones and dock bins for a new warehouse. Returns how many bins were made. */
export async function provisionStandardLayout(tx: Tx, warehouse: { id: string; code: string }): Promise<number> {
  let bins = 0;
  for (const template of STANDARD_ZONES) {
    const zone = await tx.zone.create({
      data: { warehouseId: warehouse.id, code: template.code, name: template.name, type: template.type, temperatureClass: template.temperature },
    });
    for (const bin of template.bins) {
      await tx.bin.create({
        data: {
          warehouseId: warehouse.id,
          zoneId: zone.id,
          code: bin.code,
          barcode: `BIN-${warehouse.code}-${bin.code}`,
          sizeClass: bin.size,
          pickSequence: 0,
        },
      });
      bins++;
    }
  }
  return bins;
}

/** Default barcode printed on a bin label: BIN-<warehouse>-<bin code>. */
export const defaultBinBarcode = (warehouseCode: string, binCode: string): string => `BIN-${warehouseCode}-${binCode}`;
