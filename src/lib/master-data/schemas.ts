import { z } from "zod";

import {
  checkbox,
  code,
  decimal,
  num,
  oneOf,
  optionalEmail,
  optionalNum,
  optionalText,
  optionalUuid,
  text,
  uuid,
} from "../validation";

/**
 * Validation for every master-data form. Pure (no I/O) and shared by the server
 * actions and the unit tests. Error messages are translation keys — see validation.ts.
 */

const country = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/, "invalidValue"));

// ── suppliers ────────────────────────────────────────────────────────────────

export const supplierSchema = z.object({
  code: code(30),
  name: text(120),
  contactName: optionalText(120),
  email: optionalEmail,
  phone: optionalText(40),
  addressLine1: optionalText(200),
  city: optionalText(80),
  country,
  taxId: optionalText(40),
  paymentTermsDays: num({ int: true, min: 0, max: 365 }),
  leadTimeDays: num({ int: true, min: 0, max: 365 }),
  notes: optionalText(1000),
  isActive: checkbox,
});

// ── warehouses ───────────────────────────────────────────────────────────────

export const warehouseSchema = z.object({
  code: code(10),
  name: text(120),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(80),
  municipality: optionalText(80),
  postalCode: optionalText(20),
  country,
  contactName: optionalText(120),
  contactPhone: optionalText(40),
  contactEmail: optionalEmail,
  externalId: optionalText(60),
  isActive: checkbox,
});

// ── zones & bins ─────────────────────────────────────────────────────────────

export const ZONE_TYPES = ["RECEIVING", "STORAGE", "PICKING", "STAGING", "SHIPPING", "QUARANTINE", "RETURNS", "DAMAGED"] as const;
export const TEMPERATURES = ["AMBIENT", "CHILLED", "FROZEN"] as const;
export const SIZES = ["SMALL", "MEDIUM", "LARGE", "PALLET"] as const;
export const BIN_STATUSES = ["ACTIVE", "BLOCKED", "MAINTENANCE"] as const;

export const zoneSchema = z.object({
  code: code(10),
  name: text(80),
  type: oneOf(ZONE_TYPES),
  temperatureClass: oneOf(TEMPERATURES),
  isActive: checkbox,
});

export const binSchema = z.object({
  zoneId: uuid,
  code: code(30),
  barcode: optionalText(60),
  aisle: optionalText(10),
  rack: optionalText(10),
  level: optionalText(10),
  position: optionalText(10),
  pickSequence: num({ int: true, min: 0, max: 1_000_000 }),
  sizeClass: oneOf(SIZES),
  maxWeightKg: optionalNum({ min: 0, exclusiveMin: true, max: 100_000 }),
  maxVolumeM3: optionalNum({ min: 0, exclusiveMin: true, max: 1_000 }),
  maxUnits: optionalNum({ min: 0, exclusiveMin: true, max: 10_000_000 }),
  isPickFace: checkbox,
  allowMixedSku: checkbox,
  status: oneOf(BIN_STATUSES),
});

/** "Generate bins": aisle × racks × levels in one go. */
export const binGeneratorSchema = z
  .object({
    zoneId: uuid,
    aisle: code(10),
    rackFrom: num({ int: true, min: 1, max: 99 }),
    rackTo: num({ int: true, min: 1, max: 99 }),
    levelFrom: num({ int: true, min: 1, max: 9 }),
    levelTo: num({ int: true, min: 1, max: 9 }),
    sizeClass: oneOf(SIZES),
    pickFaceLevel1: checkbox,
    startSequence: num({ int: true, min: 0, max: 1_000_000 }),
    sequenceStep: num({ int: true, min: 1, max: 1_000 }),
    /** Pickers walk this aisle from the highest rack down (alternate aisles run in opposite directions). */
    reverseDirection: checkbox,
  })
  .superRefine((value, ctx) => {
    if (value.rackTo < value.rackFrom) ctx.addIssue({ code: "custom", path: ["rackTo"], message: `tooSmall:${value.rackFrom}` });
    if (value.levelTo < value.levelFrom) ctx.addIssue({ code: "custom", path: ["levelTo"], message: `tooSmall:${value.levelFrom}` });
    const count = (value.rackTo - value.rackFrom + 1) * (value.levelTo - value.levelFrom + 1);
    if (count > 500) ctx.addIssue({ code: "custom", path: ["rackTo"], message: "tooLarge:500" });
  });

export const BIN_STATUS_VALUES = BIN_STATUSES;

// ── SKUs ─────────────────────────────────────────────────────────────────────

export const TRACKING = ["NONE", "BATCH", "SERIAL"] as const;
export const STRATEGIES = ["FIFO", "FEFO"] as const;
export const COSTING = ["FIFO", "MOVING_AVERAGE"] as const;
export const SKU_STATUSES = ["ACTIVE", "INACTIVE", "DISCONTINUED"] as const;
export const BARCODE_TYPES = ["EAN13", "UPC_A", "CODE128", "QR", "RFID_EPC", "INTERNAL"] as const;

export const skuSchema = z
  .object({
    code: code(40),
    name: text(160),
    description: optionalText(1000),
    categoryId: uuid,
    brand: optionalText(80),
    baseUom: text(10).transform((v) => v.toUpperCase()),
    unitsPerCase: optionalNum({ int: true, min: 0, exclusiveMin: true, max: 100_000 }),
    trackingType: oneOf(TRACKING),
    hasExpiry: checkbox,
    shelfLifeDays: optionalNum({ int: true, min: 0, exclusiveMin: true, max: 36_500 }),
    minRemainingShelfLifeDays: optionalNum({ int: true, min: 0, max: 36_500 }),
    allocationStrategy: oneOf(STRATEGIES),
    costingMethod: oneOf(COSTING),
    standardCost: decimal(4, { max: 10_000_000 }),
    listPrice: decimal(2, { max: 10_000_000 }),
    weightKg: optionalNum({ min: 0, exclusiveMin: true, max: 100_000 }),
    lengthCm: optionalNum({ min: 0, exclusiveMin: true, max: 10_000 }),
    widthCm: optionalNum({ min: 0, exclusiveMin: true, max: 10_000 }),
    heightCm: optionalNum({ min: 0, exclusiveMin: true, max: 10_000 }),
    temperatureClass: oneOf(TEMPERATURES),
    sizeClass: oneOf(SIZES),
    isHazmat: checkbox,
    status: oneOf(SKU_STATUSES),
    externalId: optionalText(60),
  })
  .superRefine((v, ctx) => {
    // Expiry only makes sense per batch, and FEFO needs an expiry date to sort on.
    if (v.hasExpiry && v.trackingType !== "BATCH") {
      ctx.addIssue({ code: "custom", path: ["trackingType"], message: "expiryNeedsBatch" });
    }
    if (v.hasExpiry && v.shelfLifeDays === null) {
      ctx.addIssue({ code: "custom", path: ["shelfLifeDays"], message: "required" });
    }
    if (!v.hasExpiry && v.allocationStrategy === "FEFO") {
      ctx.addIssue({ code: "custom", path: ["allocationStrategy"], message: "fefoNeedsExpiry" });
    }
    if (v.minRemainingShelfLifeDays !== null && v.shelfLifeDays !== null && v.minRemainingShelfLifeDays > v.shelfLifeDays) {
      ctx.addIssue({ code: "custom", path: ["minRemainingShelfLifeDays"], message: `tooLarge:${v.shelfLifeDays}` });
    }
  });

export const skuBarcodeSchema = z.object({
  barcode: text(60),
  type: oneOf(BARCODE_TYPES),
  packQty: num({ int: true, min: 0, exclusiveMin: true, max: 100_000 }),
  isPrimary: checkbox,
});

export const skuSupplierSchema = z.object({
  supplierId: uuid,
  supplierSku: optionalText(60),
  unitCost: decimal(4, { max: 10_000_000 }),
  minOrderQty: num({ min: 0, exclusiveMin: true, max: 10_000_000 }),
  leadTimeDays: optionalNum({ int: true, min: 0, max: 365 }),
  isPreferred: checkbox,
});

export const skuWarehouseSettingSchema = z
  .object({
    warehouseId: uuid,
    isStocked: checkbox,
    reorderPoint: num({ min: 0, max: 10_000_000 }),
    reorderQty: num({ min: 0, max: 10_000_000 }),
    minStock: num({ min: 0, max: 10_000_000 }),
    maxStock: optionalNum({ min: 0, max: 10_000_000 }),
    safetyStock: num({ min: 0, max: 10_000_000 }),
    defaultPickBinId: optionalUuid,
  })
  .superRefine((v, ctx) => {
    if (v.maxStock !== null && v.maxStock < v.minStock) {
      ctx.addIssue({ code: "custom", path: ["maxStock"], message: `tooSmall:${v.minStock}` });
    }
  });
