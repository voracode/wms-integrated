/**
 * Business units, phase 3, tried against a real PostgreSQL: codes and barcodes unique per unit, the REST API and its
 * feeds limited to the unit of the calling key, webhook events delivered only to that unit's endpoints, and the unit
 * administration rules.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBusinessUnit, updateBusinessUnit } from "../admin/business-units";
import { encryptSecret } from "../crypto";
import { getDb } from "../db";
import { DomainError, type Actor } from "../domain";
import { resolveSkuCode } from "../inbound/lookup";
import { createApiKey } from "../integration/admin";
import type { ApiPrincipal } from "../integration/api/auth";
import { listReceipts, listValuation } from "../integration/api/feeds";
import { availableToPromise, createOrderFromApi, createPurchaseOrderFromApi, getOrderForApi, upsertSku } from "../integration/api/services";
import { apiActor } from "../integration/api/system-actor";
import { pollOutbox, type DispatchDeps } from "../integration/dispatcher";
import { enqueueEvent } from "../outbox";

const db = getDb();
const uid = randomUUID().slice(0, 8).toUpperCase();

let vrk: { id: string; code: string };
let brd: { id: string; code: string };
let admin: Actor;
let categoryId: string;
let brdWarehouse: { id: string; code: string };
const createdWarehouses: string[] = [];
const createdEndpoints: string[] = [];

const principal = (unit: { id: string; code: string }, over: Partial<ApiPrincipal> = {}): ApiPrincipal => ({
  // The key id lands in audit rows (a uuid column): a made-up one is fine, nothing joins on it.
  keyId: "00000000-0000-4000-8000-000000000000", name: `test ${unit.code}`, system: "ERP", businessUnitId: unit.id, businessUnitCode: unit.code, scopes: [], channels: [], rateLimitPerMinute: 0, ...over,
});

async function rejects(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((error: unknown) => error instanceof DomainError && error.code === code);
}

beforeAll(async () => {
  vrk = await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true, code: true } });
  brd = await db.businessUnit.findUniqueOrThrow({ where: { code: "BRD" }, select: { id: true, code: true } });
  categoryId = (await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: "admin@wms.local" } });
  admin = { id: adminUser.id, email: adminUser.email, role: adminUser.role, allWarehouses: true, warehouseIds: [], allBusinessUnits: true, businessUnitIds: [] };
  // A Branditall warehouse of this run ("Z…" so suites that take the first warehouse by code keep theirs).
  brdWarehouse = await db.warehouse.create({ data: { code: `ZBRD-${uid}`, name: "Branditall test warehouse", businessUnitId: brd.id }, select: { id: true, code: true } });
  createdWarehouses.push(brdWarehouse.id);
});

afterAll(async () => {
  await db.webhookEndpoint.updateMany({ where: { id: { in: createdEndpoints } }, data: { isActive: false, disabledAt: new Date() } });
  await db.warehouse.updateMany({ where: { id: { in: createdWarehouses } }, data: { isActive: false } });
  await db.$disconnect();
});

describe("codes are unique per unit", () => {
  it("lets two units keep the same SKU code and barcode, and a scan finds the warehouse's own", async () => {
    const code = `TWIN-${uid}`;
    const ean = `99${uid.replace(/[^0-9]/g, "").padEnd(8, "7")}`;
    const vrkSku = await db.sku.create({ data: { code, name: "Vorakai item", categoryId, businessUnitId: vrk.id } });
    await db.skuBarcode.create({ data: { skuId: vrkSku.id, barcode: ean } });
    const brdSku = await db.sku.create({ data: { code, name: "Branditall item", categoryId, businessUnitId: brd.id } });
    // Whatever unit is sent, the barcode takes its SKU's.
    const barcode = await db.skuBarcode.create({ data: { skuId: brdSku.id, barcode: ean, businessUnitId: vrk.id } });
    expect(barcode.businessUnitId).toBe(brd.id);
    await expect(db.sku.create({ data: { code, name: "Twin", categoryId, businessUnitId: brd.id } })).rejects.toThrow();
    await expect(db.skuBarcode.create({ data: { skuId: vrkSku.id, barcode: ean } })).rejects.toThrow();

    const dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } });
    expect((await resolveSkuCode(db, dil.id, ean))?.sku.id).toBe(vrkSku.id);
    expect((await resolveSkuCode(db, brdWarehouse.id, ean))?.sku.id).toBe(brdSku.id);
    expect((await resolveSkuCode(db, brdWarehouse.id, code.toLowerCase()))?.sku.id).toBe(brdSku.id);
  });

  it("lets two units keep the same supplier code", async () => {
    const code = `SUP-T${uid}`;
    await db.supplier.create({ data: { code, name: "Vorakai side", businessUnitId: vrk.id } });
    await db.supplier.create({ data: { code, name: "Branditall side", businessUnitId: brd.id } });
    await expect(db.supplier.create({ data: { code, name: "Twin", businessUnitId: brd.id } })).rejects.toThrow();
  });
});

describe("the REST API stays inside the key's unit", () => {
  it("creates a SKU in the key's unit even when another unit has the code", async () => {
    const code = `APIDUP-${uid}`;
    await db.sku.create({ data: { code, name: "Vorakai original", categoryId, businessUnitId: vrk.id } });
    const actor = await apiActor(principal(brd), "req-1", null);
    const result = await upsertSku(actor, principal(brd), { code, externalId: `BRD-ITEM-${uid}`, name: "Branditall paracetamol", categoryCode: "GRO", brand: "Mr. Loriku" });
    expect(result.created).toBe(true);
    const created = await db.sku.findUniqueOrThrow({ where: { id: result.id }, include: { brandRef: true } });
    expect(created.businessUnitId).toBe(brd.id);
    expect(created.brandRef?.businessUnitId).toBe(brd.id);
    expect((await db.sku.findFirstOrThrow({ where: { code, businessUnitId: vrk.id } })).name).toBe("Vorakai original");
  });

  it("refuses another unit's channel, warehouse and supplier", async () => {
    const actor = await apiActor(principal(brd), "req-2", null);
    const lines = [{ sku: "PCA-TPA-100", qty: 1 }];
    const order = { channel: "MKT-TL", externalOrderId: `X-${uid}`, customer: { name: "A" }, shipTo: { name: "A", line1: "Rua 1" }, lines };
    await rejects(createOrderFromApi(actor, principal(brd), order), "channelRequired");
    await rejects(createPurchaseOrderFromApi(actor, principal(brd), { externalId: `PO-${uid}`, supplierCode: "SUP-STPL", warehouseCode: brdWarehouse.code, lines: [{ skuCode: "PCA-TPA-100", qty: 1, unitCost: "1" }] }), "invalidSupplier");
    await db.supplier.create({ data: { code: `SUP-B${uid}`, name: "Branditall supplier", businessUnitId: brd.id } });
    await rejects(createPurchaseOrderFromApi(actor, principal(brd), { externalId: `PO2-${uid}`, supplierCode: `SUP-B${uid}`, warehouseCode: "DIL", lines: [{ skuCode: "PCA-TPA-100", qty: 1, unitCost: "1" }] }), "warehouseRequired");
  });

  it("answers an order of another unit like one that does not exist", async () => {
    const actor = await apiActor(principal(vrk), "req-3", null);
    const externalOrderId = `UNIT-${uid}`;
    await createOrderFromApi(actor, principal(vrk), { channel: "MKT-TL", externalOrderId, warehouse: "DIL", customer: { name: "B" }, shipTo: { name: "B", line1: "Rua 2" }, lines: [{ sku: "PCA-TPA-100", qty: 1 }] });
    expect((await getOrderForApi(principal(vrk), "MKT-TL", externalOrderId)).externalOrderId).toBe(externalOrderId);
    await rejects(getOrderForApi(principal(brd), "MKT-TL", externalOrderId), "notFound");
  });

  it("acts only on the key's warehouses", async () => {
    const actor = await apiActor(principal(brd), "req-4", null);
    expect(actor.allWarehouses).toBe(false);
    expect(actor.warehouseIds).toContain(brdWarehouse.id);
    expect(actor.warehouseIds).not.toContain((await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" } })).id);
  });

  it("feeds and stock hold only the key's unit", async () => {
    const receipts = await listReceipts(brd.id, { limit: 200 });
    expect(receipts.items.every((r) => !["DIL", "BCU"].includes(r.warehouse))).toBe(true);
    const valuation = await listValuation(brd.id, { limit: 200 });
    expect(valuation.items.every((v) => v.warehouse !== "DIL" && v.warehouse !== "BCU")).toBe(true);
    const stock = await availableToPromise({ principal: principal(brd), warehouseCode: brdWarehouse.code, limit: 500 });
    const brdCodes = new Set((await db.sku.findMany({ where: { businessUnitId: brd.id }, select: { code: true } })).map((s) => s.code));
    expect(stock.items.every((row) => brdCodes.has(row.sku))).toBe(true);
    await rejects(availableToPromise({ principal: principal(brd), warehouseCode: "DIL", limit: 10 }), "warehouseRequired");
  });

  it("creates keys for one unit, limited to that unit's channels", async () => {
    await rejects(createApiKey(admin, { name: "No unit", system: "ERP", scopes: ["stock:read"], rateLimitPerMinute: 10, expiresAt: null }), "businessUnitRequired");
    await rejects(createApiKey(admin, { businessUnitId: brd.id, name: "Wrong channel", system: "MARKETPLACE", scopes: ["stock:read"], rateLimitPerMinute: 10, expiresAt: null, allowedChannels: ["MKT-TL"] }), "integrationChannelsInvalid");
    const ml = await db.salesChannel.findFirst({ where: { businessUnitId: brd.id } });
    if (ml) {
      const created = await createApiKey(admin, { businessUnitId: brd.id, name: `ML ${uid}`, system: "MARKETPLACE", scopes: ["stock:read"], rateLimitPerMinute: 10, expiresAt: null, allowedChannels: [ml.code] });
      expect((await db.apiKey.findUniqueOrThrow({ where: { id: created.id } })).businessUnitId).toBe(brd.id);
    }
    const manager: Actor = { ...admin, role: "SUPER_ADMIN", allWarehouses: false, allBusinessUnits: false, businessUnitIds: [vrk.id] };
    await rejects(createApiKey(manager, { businessUnitId: brd.id, name: "Other unit", system: "ERP", scopes: ["stock:read"], rateLimitPerMinute: 10, expiresAt: null }), "forbidden");
  });
});

describe("webhook events reach only their unit's endpoints", () => {
  it("fills the unit from the warehouse and fans out to that unit alone", async () => {
    const endpoint = async (businessUnitId: string) => {
      const row = await db.webhookEndpoint.create({
        data: { name: `Unit hook ${uid}`, system: "ERP", businessUnitId, url: "http://127.0.0.1:9/hook", subscribedEvents: [`unit.test.${uid}`], signingSecretEnc: encryptSecret("whsec_x"), isActive: true },
      });
      createdEndpoints.push(row.id);
      return row;
    };
    const [vrkHook, brdHook] = await Promise.all([endpoint(vrk.id), endpoint(brd.id)]);
    const eventId = await enqueueEvent(db, { aggregateType: "Test", aggregateId: randomUUID(), eventType: `unit.test.${uid}`, warehouseId: brdWarehouse.id, payload: {} });
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).businessUnitId).toBe(brd.id);

    const deps: DispatchDeps = {
      db, enqueue: async (id, attempt) => `job_${id}_${attempt}`, send: async () => ({ status: 200, body: "" }) as never, now: () => new Date(), random: () => 0.5,
      config: { batchSize: 500, backoffBaseMs: 5_000, backoffMaxMs: 600_000, breakerThreshold: 100, allowPrivateNetworks: true, staleLockMs: 300_000, staleInFlightMs: 300_000, overdueMs: 60_000 },
    };
    while ((await pollOutbox(deps, "unit-test")) > 0);
    const deliveries = await db.webhookDelivery.findMany({ where: { outboxEventId: eventId }, select: { endpointId: true } });
    expect(deliveries.map((d) => d.endpointId)).toEqual([brdHook.id]);
    expect(deliveries.map((d) => d.endpointId)).not.toContain(vrkHook.id);
  });
});

describe("unit administration", () => {
  it("creates units with unique codes and never switches the default off", async () => {
    const code = `T${uid.slice(0, 6)}`;
    const input = { code, name: "Test unit", legalName: "Test unit, Lda", taxId: null, logoUrl: null, accentColor: "#123abc", currency: "USD", isActive: false };
    const { id } = await createBusinessUnit(admin, input);
    expect((await db.businessUnit.findUniqueOrThrow({ where: { id } })).accentColor).toBe("#123ABC");
    await rejects(createBusinessUnit(admin, input), "businessUnitDuplicate");
    await rejects(createBusinessUnit(admin, { ...input, code: "x" }), "businessUnitCodeInvalid");
    await rejects(updateBusinessUnit(admin, vrk.id, { name: "Vorakai", legalName: "Vorakai, Lda", taxId: null, logoUrl: "/brand/vrk.png", accentColor: "#E3262B", currency: "USD", isActive: false }), "businessUnitDefaultInactive");
    const unitAdmin: Actor = { ...admin, allWarehouses: false, allBusinessUnits: false, businessUnitIds: [vrk.id] };
    await rejects(createBusinessUnit(unitAdmin, { ...input, code: `U${uid.slice(0, 6)}` }), "forbidden");
  });
});
