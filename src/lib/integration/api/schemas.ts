import { z } from "zod";

/** Request bodies of the REST API. All strict: an unknown field is a typo that must be reported, not ignored. */

const code = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, "letters, digits and . _ - / only");
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullish();
const qty = z.number().positive().max(1_000_000_000);
const money = z.number().min(0).max(1_000_000_000);
const dimension = z.number().positive().max(100_000).nullish();
const isoDate = z.iso.date();
const isoTime = z.iso.datetime({ offset: true });

export const skuBody = z
  .object({
    code,
    externalId: text(80),
    name: text(200),
    description: optionalText(2000),
    categoryCode: code,
    brand: optionalText(120),
    baseUom: text(16).optional(),
    unitsPerCase: z.number().int().positive().max(100_000).nullish(),
    trackingType: z.enum(["NONE", "BATCH", "SERIAL"]).optional(),
    hasExpiry: z.boolean().optional(),
    shelfLifeDays: z.number().int().positive().max(36_500).nullish(),
    minRemainingShelfLifeDays: z.number().int().positive().max(36_500).nullish(),
    allocationStrategy: z.enum(["FIFO", "FEFO"]).optional(),
    costingMethod: z.enum(["MOVING_AVERAGE", "FIFO"]).optional(),
    standardCost: money.optional(),
    listPrice: money.optional(),
    weightKg: dimension,
    lengthCm: dimension,
    widthCm: dimension,
    heightCm: dimension,
    temperatureClass: z.enum(["AMBIENT", "CHILLED", "FROZEN"]).optional(),
    sizeClass: z.enum(["SMALL", "MEDIUM", "LARGE", "PALLET"]).optional(),
    status: z.enum(["ACTIVE", "INACTIVE", "DISCONTINUED"]).optional(),
    barcodes: z.array(z.object({ barcode: text(64), packQty: z.number().int().positive().max(100_000).optional(), isPrimary: z.boolean().optional() }).strict()).max(20).optional(),
  })
  .strict();

export const purchaseOrderBody = z
  .object({
    externalId: text(80),
    supplierCode: code,
    warehouseCode: code,
    expectedDate: isoDate.nullish(),
    notes: optionalText(1000),
    release: z.boolean().optional(),
    lines: z.array(z.object({ skuCode: code, qty, unitCost: z.string().regex(/^\d{1,10}(\.\d{1,4})?$/, "a decimal with at most 4 places, e.g. \"1.2500\"") }).strict()).min(1).max(500),
  })
  .strict();

export const orderBody = z
  .object({
    channel: code,
    externalOrderId: text(80),
    warehouse: code.optional(),
    orderedAt: isoTime.optional(),
    priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
    customer: z.object({ name: text(160), email: optionalText(160), phone: optionalText(40) }).strict(),
    shipTo: z
      .object({ name: text(160), phone: optionalText(40), line1: text(200), line2: optionalText(200), city: optionalText(100), municipality: optionalText(100), postalCode: optionalText(20), country: z.string().trim().length(2).toUpperCase().optional() })
      .strict(),
    shippingMethod: optionalText(40),
    shippingFee: money.optional(),
    notes: optionalText(1000),
    lines: z.array(z.object({ sku: code, qty, unitPrice: money.optional(), externalLineId: text(80).optional() }).strict()).min(1).max(200),
  })
  .strict();

export const cancelBody = z.object({ channel: code, reason: text(500) }).strict();

export const bookingBody = z
  .object({ bookingRef: text(80), labelUrl: z.url({ protocol: /^https$/ }).max(2048).nullish(), shippingCost: money.optional(), serviceLevel: optionalText(40), pickupScheduledAt: isoTime.nullish() })
  .strict();

export const trackingBody = z
  .object({
    events: z
      .array(
        z
          .object({
            externalEventId: text(120),
            status: z.enum(["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED_DELIVERY", "RETURNED"]),
            description: optionalText(500),
            location: optionalText(200),
            occurredAt: isoTime,
          })
          .strict(),
      )
      .min(1)
      .max(100),
    podSignedBy: optionalText(160),
    podUrl: z.url({ protocol: /^https$/ }).max(2048).nullish(),
  })
  .strict();

export const journalAckBody = z
  .object({ status: z.enum(["POSTED", "FAILED"]), externalJournalId: z.string().trim().min(1).max(120).nullish(), failureReason: optionalText(500) })
  .strict();

export const requisitionAckBody = z.object({ externalRef: text(120) }).strict();

/** PUT /api/v1/listings: the channel's listings, created or updated by SKU (all rows or none). */
export const listingsBody = z
  .object({
    channel: code,
    listings: z
      .array(
        z
          .object({
            externalSku: text(100),
            sku: code,
            externalListingId: optionalText(100),
            active: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();