/**
 * The REST API against a real PostgreSQL (and Redis for the rate limiter): authentication that never says which part
 * was wrong, scopes, rate limits, strict validation, idempotency, the business endpoints and their audit trail. Route
 * handlers are called directly with real Request objects, exactly as Next.js calls them.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { POST as bookingPOST } from "@/app/api/v1/shipments/[awb]/booking/route";
import { GET as shipmentGET } from "@/app/api/v1/shipments/[awb]/route";
import { POST as trackingPOST } from "@/app/api/v1/shipments/[awb]/tracking/route";
import { POST as journalAckPOST } from "@/app/api/v1/journals/[entryNumber]/ack/route";
import { GET as journalsGET } from "@/app/api/v1/journals/route";
import { GET as orderGET } from "@/app/api/v1/orders/[externalOrderId]/route";
import { POST as orderCancelPOST } from "@/app/api/v1/orders/[externalOrderId]/cancel/route";
import { POST as ordersPOST } from "@/app/api/v1/orders/route";
import { POST as poPOST } from "@/app/api/v1/purchase-orders/route";
import { GET as receiptsGET } from "@/app/api/v1/receipts/route";
import { GET as requisitionsGET } from "@/app/api/v1/requisitions/route";
import { POST as skusPOST } from "@/app/api/v1/skus/route";
import { GET as stockGET } from "@/app/api/v1/stock/route";
import { GET as valuationGET } from "@/app/api/v1/valuation/route";

import { createJournalEntry, getGlAccounts } from "../../accounting";
import { getDb } from "../../db";
import type { Actor } from "../../domain";
import { dateOnlyFromToday } from "../../../../prisma/seed/context";
import { postMovement } from "../../inventory/posting";
import { createApiKey, revokeApiKey } from "../admin";
import { publishAtpChanges } from "../atp";
import { encodeCursor } from "../api/handler";
import type { ApiScope } from "../catalog";

const db = getDb();
let admin: Actor;
let dil: { id: string; code: string };
let bin: { id: string };
/** The seeded unit every test key belongs to (the seed's warehouses, SKUs and channels are all VRK). */
let vrkId: string;

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function newKey(scopes: ApiScope[], over: { rate?: number; system?: string } = {}) {
  const created = await createApiKey(admin, { businessUnitId: vrkId, name: `API test ${randomUUID().slice(0, 8)}`, system: over.system ?? "MARKETPLACE", scopes, rateLimitPerMinute: over.rate ?? 1_000, expiresAt: null });
  return { ...created };
}

// Response bodies are whatever the API returns; the tests assert on their shape, so they are read untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dyn = any;
type Handler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;
async function call(handler: unknown, method: string, path: string, options: { key?: string | null; body?: unknown; raw?: string; headers?: Record<string, string>; params?: Record<string, string>; contentType?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": "203.0.113.9", ...options.headers };
  if (options.key !== null && options.key !== undefined) headers.authorization = `Bearer ${options.key}`;
  const hasBody = options.body !== undefined || options.raw !== undefined;
  if (hasBody) headers["content-type"] = options.contentType ?? "application/json";
  const request = new NextRequest(`http://localhost${path}`, { method, headers, body: hasBody ? (options.raw ?? JSON.stringify(options.body)) : undefined });
  const response = await (handler as Handler)(request, { params: Promise.resolve((options.params ?? {}) as never) });
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: text ? (JSON.parse(text) as { data: Dyn; error?: { code: string; message: string; details?: unknown; requestId: string } }) : null };
}

const orderBody = (over: Record<string, unknown> = {}) => ({
  channel: "MKT-TL", externalOrderId: `API-${randomUUID().slice(0, 10)}`, warehouse: "DIL",
  customer: { name: "Test Buyer", email: "buyer@example.test" }, shipTo: { name: "Test Buyer", line1: "Rua 1", city: "Dili" },
  lines: [{ sku: "PCA-TPA-100", qty: 2 }], ...over,
});

beforeAll(async () => {
  admin = await actorFor("admin@wms.local");
  vrkId = (await db.businessUnit.findUniqueOrThrow({ where: { code: "VRK" }, select: { id: true } })).id;
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true, code: true } });
  const zone = await db.zone.upsert({ where: { warehouseId_code: { warehouseId: dil.id, code: "APT" } }, create: { warehouseId: dil.id, code: "APT", name: "API test shelves", type: "STORAGE" }, update: {} });
  bin = await db.bin.upsert({ where: { warehouseId_code: { warehouseId: dil.id, code: "APT-01" } }, create: { warehouseId: dil.id, zoneId: zone.id, code: "APT-01", pickSequence: 9_900, sizeClass: "LARGE" }, update: {}, select: { id: true } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("authentication", () => {
  it("answers every failure with the same 401, whatever was wrong with the key", async () => {
    const good = await newKey(["stock:read"]);
    const revoked = await newKey(["stock:read"]);
    await revokeApiKey(admin, revoked.id);
    const expired = await newKey(["stock:read"]);
    await db.apiKey.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    const off = await newKey(["stock:read"]);
    await db.apiKey.update({ where: { id: off.id }, data: { isActive: false } });
    const unknown = `wms_${"A".repeat(8)}_${"B".repeat(43)}`;
    const wrongSecret = `${good.keyPrefix}_${"C".repeat(43)}`;

    const attempts = [null, "garbage", unknown, wrongSecret, revoked.key, expired.key, off.key];
    const bodies = new Set<string>();
    for (const key of attempts) {
      const result = await call(stockGET, "GET", "/api/v1/stock", { key });
      expect(result.status, String(key)).toBe(401);
      expect(result.headers.get("www-authenticate")).toContain("Bearer");
      bodies.add(JSON.stringify({ code: result.json?.error?.code, message: result.json?.error?.message }));
    }
    expect(bodies.size).toBe(1); // nothing tells an attacker which part failed

    const ok = await call(stockGET, "GET", "/api/v1/stock?limit=1", { key: good.key });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-request-id")).toBeTruthy();
    const viaHeader = await call(stockGET, "GET", "/api/v1/stock?limit=1", { key: null, headers: { "x-api-key": good.key } });
    expect(viaHeader.status).toBe(200);
    const echoed = await call(stockGET, "GET", "/api/v1/stock?limit=1", { key: good.key, headers: { "x-request-id": "req-0123456789" } });
    expect(echoed.headers.get("x-request-id")).toBe("req-0123456789");
    // the key is never accepted from the URL
    expect((await call(stockGET, "GET", `/api/v1/stock?api_key=${good.key}`, { key: null })).status).toBe(401);
  });

  it("enforces scopes and the per-key rate limit", async () => {
    const reader = await newKey(["stock:read"]);
    const denied = await call(ordersPOST, "POST", "/api/v1/orders", { key: reader.key, body: orderBody() });
    expect(denied.status).toBe(403);
    expect(denied.json?.error?.code).toBe("insufficient_scope");

    const limited = await newKey(["stock:read"], { rate: 3 });
    const statuses: number[] = [];
    let last = await call(stockGET, "GET", "/api/v1/stock?limit=1", { key: limited.key });
    statuses.push(last.status);
    for (let i = 0; i < 3; i++) {
      last = await call(stockGET, "GET", "/api/v1/stock?limit=1", { key: limited.key });
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(last.json?.error?.code).toBe("rate_limited");
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(last.headers.get("ratelimit-remaining")).toBe("0");
  });
});

describe("request validation", () => {
  it("rejects malformed bodies precisely", async () => {
    const key = (await newKey(["orders:write"])).key;
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, raw: "{not json" })).json?.error?.code).toBe("invalid_json");
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body: orderBody(), contentType: "text/plain" })).status).toBe(415);
    const big = await call(ordersPOST, "POST", "/api/v1/orders", { key, raw: JSON.stringify({ pad: "x".repeat(1_100_000) }) });
    expect(big.status).toBe(413);

    const typo = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: { ...orderBody(), shipTo: { name: "A", line1: "B", citty: "Dili" } } });
    expect(typo.status).toBe(400);
    expect(typo.json?.error?.code).toBe("validation_failed");
    expect(JSON.stringify(typo.json?.error?.details)).toContain("shipTo");
    const negative = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: orderBody({ lines: [{ sku: "PCA-TPA-100", qty: -1 }] }) });
    expect(negative.status).toBe(400);
    const empty = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: orderBody({ lines: [] }) });
    expect(empty.status).toBe(400);
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body: orderBody({ lines: [{ sku: "NO-SUCH-SKU", qty: 1 }] }) })).json?.error?.code).toBe("skuNotOrderable");
  });
});

describe("orders and idempotency", () => {
  it("creates an order once however many times the same request is retried, and refuses a changed request under the same key", async () => {
    const key = (await newKey(["orders:write", "orders:read"])).key;
    const body = orderBody();
    const idem = { "idempotency-key": `retry-${randomUUID()}` };

    const first = await call(ordersPOST, "POST", "/api/v1/orders", { key, body, headers: idem });
    expect(first.status).toBe(201);
    expect(first.json?.data).toMatchObject({ orderNumber: expect.stringMatching(/^SO-\d{4}-\d{5}$/) });
    const replay = await call(ordersPOST, "POST", "/api/v1/orders", { key, body, headers: idem });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.json).toEqual(first.json);
    expect(await db.salesOrder.count({ where: { externalOrderId: body.externalOrderId } })).toBe(1);

    const changed = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: { ...body, lines: [{ sku: "PCA-TPA-100", qty: 9 }] }, headers: idem });
    expect(changed.status).toBe(422);
    expect(changed.json?.error?.code).toBe("idempotency_key_reused");
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body, headers: { "idempotency-key": "bad key!" } })).json?.error?.code).toBe("invalid_idempotency_key");

    // Without a key, the channel's own order id is still unique.
    const duplicate = await call(ordersPOST, "POST", "/api/v1/orders", { key, body });
    expect(duplicate.status).toBe(409);
    expect(duplicate.json?.error?.code).toBe("orderDuplicate");

    // A refusal is an answer too: it is replayed, not re-evaluated.
    const bad = orderBody({ lines: [{ sku: "NO-SUCH-SKU", qty: 1 }] });
    const refusalKey = { "idempotency-key": `refuse-${randomUUID()}` };
    const r1 = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: bad, headers: refusalKey });
    const r2 = await call(ordersPOST, "POST", "/api/v1/orders", { key, body: bad, headers: refusalKey });
    expect([r1.status, r2.status, r2.headers.get("idempotent-replayed")]).toEqual([422, 422, "true"]);
  });

  it("keeps the channel's own line ids and refuses lines that cannot each keep theirs", async () => {
    const { key } = await newKey(["orders:write", "orders:read"]);
    const body = orderBody({ lines: [{ sku: "PCA-TPA-100", qty: 2, externalLineId: "PO-LINE-7" }, { sku: "PCA-TPA-100", qty: 1, externalLineId: "PO-LINE-7" }] });
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body })).status).toBe(201); // one SKU, one id: merged
    const fetched = await call(orderGET, "GET", `/api/v1/orders/${body.externalOrderId}?channel=MKT-TL`, { key, params: { externalOrderId: body.externalOrderId } });
    expect(fetched.json?.data).toMatchObject({ lines: [{ sku: "PCA-TPA-100", externalLineId: "PO-LINE-7", ordered: "3" }] });

    const mismatch = orderBody({ lines: [{ sku: "PCA-TPA-100", qty: 1, externalLineId: "A" }, { sku: "PCA-TPA-100", qty: 1, externalLineId: "B" }] });
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body: mismatch })).json?.error?.code).toBe("orderLineIdMismatch");
    const duplicate = orderBody({ lines: [{ sku: "PCA-TPA-100", qty: 1, externalLineId: "A" }, { sku: "PCA-SHA-200", qty: 1, externalLineId: "A" }] });
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body: duplicate })).json?.error?.code).toBe("orderLineIdDuplicate");
    const tooLong = orderBody({ lines: [{ sku: "PCA-TPA-100", qty: 1, externalLineId: "x".repeat(81) }] });
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key, body: tooLong })).status).toBe(400);
  });

  it("reads and cancels an order through the API, with an audit row that names the API key", async () => {
    const created = await newKey(["orders:write", "orders:read"]);
    const body = orderBody();
    const requestId = `audit-${randomUUID()}`; // the test database keeps audit rows between runs
    const placed = await call(ordersPOST, "POST", "/api/v1/orders", { key: created.key, body, headers: { "x-request-id": requestId } });
    expect(placed.status).toBe(201);

    const fetched = await call(orderGET, "GET", `/api/v1/orders/${body.externalOrderId}?channel=MKT-TL`, { key: created.key, params: { externalOrderId: body.externalOrderId } });
    expect(fetched.status).toBe(200);
    expect(fetched.json?.data).toMatchObject({ channel: "MKT-TL", externalOrderId: body.externalOrderId, lines: [{ sku: "PCA-TPA-100", ordered: "2" }] });
    expect((await call(orderGET, "GET", `/api/v1/orders/${body.externalOrderId}`, { key: created.key, params: { externalOrderId: body.externalOrderId } })).json?.error?.code).toBe("channelRequired");
    expect((await call(orderGET, "GET", "/api/v1/orders/nope?channel=MKT-TL", { key: created.key, params: { externalOrderId: "nope" } })).status).toBe(404);

    const cancelled = await call(orderCancelPOST, "POST", `/api/v1/orders/${body.externalOrderId}/cancel`, { key: created.key, body: { channel: "MKT-TL", reason: "Buyer changed their mind" }, params: { externalOrderId: body.externalOrderId } });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json?.data).toMatchObject({ status: "CANCELLED" });
    const again = await call(orderCancelPOST, "POST", `/api/v1/orders/${body.externalOrderId}/cancel`, { key: created.key, body: { channel: "MKT-TL", reason: "again" }, params: { externalOrderId: body.externalOrderId } });
    expect(again.status).toBe(409);

    const audit = await db.auditLog.findFirst({ where: { action: "order.create", requestId } });
    expect(audit).toMatchObject({ source: "API", apiKeyId: created.id, userEmail: "integration@wms.local" });
    const user = await db.user.findUniqueOrThrow({ where: { email: "integration@wms.local" } });
    expect(user.isActive).toBe(false); // the integration identity can never sign in
  });
});

describe("master data and purchase orders (ERP)", () => {
  it("creates and updates SKUs, protects local ones, and refuses to change how stock is held", async () => {
    const key = (await newKey(["skus:write"], { system: "ERP" })).key;
    const code = `ERP-${randomUUID().slice(0, 8).toUpperCase()}`;
    const sku = { code, externalId: `ext-${code}`, name: "Imported Widget", categoryCode: "GRO", listPrice: 4.5, standardCost: 2.25, barcodes: [{ barcode: `99${Date.now()}`, packQty: 1 }] };

    const created = await call(skusPOST, "POST", "/api/v1/skus", { key, body: sku });
    expect(created.status).toBe(201);
    const row = await db.sku.findFirstOrThrow({ where: { code }, include: { batches: true, barcodes: true } });
    expect(row).toMatchObject({ source: "ERP", externalId: sku.externalId, trackingType: "NONE" });
    expect(row.batches.map((b) => b.isDefault)).toEqual([true]);
    expect(row.barcodes).toHaveLength(1);

    const updated = await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...sku, name: "Imported Widget v2", listPrice: 5 } });
    expect(updated.status).toBe(200);
    expect((await db.sku.findFirstOrThrow({ where: { code } })).name).toBe("Imported Widget v2");

    expect((await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...sku, trackingType: "SERIAL" } })).json?.error?.code).toBe("skuImmutableField");
    expect((await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...sku, categoryCode: "NOPE" } })).json?.error?.code).toBe("categoryUnknown");
    expect((await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...sku, barcodes: [{ barcode: row.barcodes[0]!.barcode }], code: "OTHER-CODE", externalId: "other-ext" } })).json?.error?.code).toBe("barcodeTaken");
    // A SKU typed in by hand in the WMS is never overwritten by an integration; another system's SKU id clash is a conflict.
    const category = await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } });
    const handmade = await db.sku.create({ data: { code: `LOCAL-${randomUUID().slice(0, 6).toUpperCase()}`, name: "Entered by hand", categoryId: category.id, source: "MANUAL" } });
    const local = await call(skusPOST, "POST", "/api/v1/skus", { key, body: { code: handmade.code, externalId: "x-1", name: "Overwrite attempt", categoryCode: "GRO" } });
    expect(local.status).toBe(422);
    expect(local.json?.error?.code).toBe("skuManagedLocally");
    const clash = await call(skusPOST, "POST", "/api/v1/skus", { key, body: { code: "PCA-SHA-200", externalId: "x-1", name: "Wrong id", categoryCode: "PCA" } });
    expect(clash.status).toBe(409);
    expect(clash.json?.error?.code).toBe("skuDuplicate");
  });

  it("creates a purchase order once per external id", async () => {
    const key = (await newKey(["purchase-orders:write"], { system: "ERP" })).key;
    const supplier = await db.supplier.findFirstOrThrow({ where: { isActive: true } });
    const body = { externalId: `PO-EXT-${randomUUID().slice(0, 8)}`, supplierCode: supplier.code, warehouseCode: "DIL", expectedDate: "2027-01-15", lines: [{ skuCode: "PCA-SHA-200", qty: 10, unitCost: "1.2500" }] };
    const first = await call(poPOST, "POST", "/api/v1/purchase-orders", { key, body });
    expect(first.status).toBe(201);
    expect(first.json?.data.poNumber).toMatch(/^PO-DIL-/);
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: first.json?.data.id } });
    expect(po).toMatchObject({ source: "ERP", externalId: body.externalId, status: "EXPECTED" });
    const again = await call(poPOST, "POST", "/api/v1/purchase-orders", { key, body });
    expect(again.status).toBe(409);
    expect(again.json?.error?.code).toBe("poDuplicate");
    expect((await call(poPOST, "POST", "/api/v1/purchase-orders", { key, body: { ...body, externalId: "other-1", lines: [{ skuCode: "NO-SKU", qty: 1, unitCost: "1.00" }] } })).json?.error?.code).toBe("unknownCode");
    expect((await call(poPOST, "POST", "/api/v1/purchase-orders", { key, body: { ...body, externalId: "other-2", lines: [{ skuCode: "PCA-SHA-200", qty: 1, unitCost: "1.123456" }] } })).status).toBe(400);
  });
});

describe("available to promise (marketplace)", () => {
  it("promises only what can really be reserved, scaled by the channel's share and rounded down", async () => {
    const erp = (await newKey(["skus:write"], { system: "ERP" })).key;
    const code = `ATP-${randomUUID().slice(0, 8).toUpperCase()}`;
    await call(skusPOST, "POST", "/api/v1/skus", { key: erp, body: { code, externalId: `e-${code}`, name: "ATP widget", categoryCode: "GRO" } });
    const sku = await db.sku.findFirstOrThrow({ where: { code }, include: { batches: true } });
    const channel = await db.salesChannel.findFirstOrThrow({ where: { code: "MKT-TL" } });
    await db.channelListing.create({ data: { salesChannelId: channel.id, skuId: sku.id, externalSku: `MKT-${code}` } });

    // 10 on the shelf (3 already reserved), 5 in a lot that has expired, 4 in a blocked lot: only 7 can be sold.
    const good = sku.batches[0]!;
    const expired = await db.batch.create({ data: { skuId: sku.id, batchNo: "OLD", expiryDate: dateOnlyFromToday(-5) } });
    const blocked = await db.batch.create({ data: { skuId: sku.id, batchNo: "BAD", status: "BLOCKED" } });
    await db.$transaction(async (tx) => {
      for (const [batchId, qty] of [[good.id, 10], [expired.id, 5], [blocked.id, 4]] as const) {
        await postMovement(tx, { warehouseId: dil.id, binId: bin.id, skuId: sku.id, batchId, status: "AVAILABLE", qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL" });
      }
    });
    await db.stockBalance.updateMany({ where: { binId: bin.id, skuId: sku.id, batchId: good.id }, data: { qtyAllocated: 3 } });

    const key = (await newKey(["stock:read"])).key;
    const forChannel = await call(stockGET, "GET", `/api/v1/stock?channel=MKT-TL&warehouse=DIL&sku=MKT-${code}`, { key });
    expect(forChannel.status).toBe(200);
    expect(forChannel.json?.data.items).toEqual([{ sku: code, externalSku: `MKT-${code}`, onHand: "10", available: "7", atp: "5" }]); // 80 % of 7 = 5.6 → 5
    const everything = await call(stockGET, "GET", `/api/v1/stock?warehouse=DIL&sku=${code}`, { key });
    expect(everything.json?.data.items).toEqual([{ sku: code, externalSku: null, onHand: "10", available: "7", atp: "7" }]);
    expect((await call(stockGET, "GET", "/api/v1/stock?channel=NOPE", { key })).json?.error?.code).toBe("channelRequired");
    expect((await call(stockGET, "GET", "/api/v1/stock?warehouse=NOPE", { key })).json?.error?.code).toBe("warehouseRequired");
    const page = await call(stockGET, "GET", "/api/v1/stock?warehouse=DIL&limit=2", { key });
    expect(page.json?.data.items).toHaveLength(2);
    expect(page.json?.data.nextCursor).toBeTruthy();
  });
});

describe("shipments (TMS)", () => {
  async function handedOverShipment(status: "HANDED_OVER" | "LABEL_CREATED" = "HANDED_OVER") {
    const channel = await db.salesChannel.findFirstOrThrow({ where: { code: "MKT-TL" } });
    const courier = await db.courier.findFirstOrThrow({ where: { code: "DILI-EXP" } });
    const sku = await db.sku.findFirstOrThrow({ where: { code: "PCA-TPA-100" } });
    const uid = randomUUID().slice(0, 8);
    const order = await db.salesOrder.create({
      data: {
        orderNumber: `SO-TRK-${uid}`, salesChannelId: channel.id, externalOrderId: `TRK-${uid}`, warehouseId: dil.id, status: "SHIPPED", orderedAt: new Date(), slaDueAt: new Date(), customerName: "T", shipToName: "T", shipToLine1: "Rua",
        lines: { create: [{ lineNo: 1, skuId: sku.id, qtyOrdered: 1 }] },
      },
    });
    const awb = `AWB-TRK-${uid}`.toUpperCase();
    await db.shipment.create({ data: { shipmentNumber: `SH-TRK-${uid}`, warehouseId: dil.id, salesOrderId: order.id, courierId: courier.id, status, awbNumber: awb, handedOverAt: new Date() } });
    return { awb, orderId: order.id };
  }

  it("books the carrier, records tracking idempotently and only ever moves forward", async () => {
    const key = (await newKey(["shipments:read", "shipments:write", "tracking:write"], { system: "TMS" })).key;
    const { awb, orderId } = await handedOverShipment();
    const params = { awb };

    expect((await call(bookingPOST, "POST", `/api/v1/shipments/${awb}/booking`, { key, params, body: { bookingRef: "BK-1", shippingCost: 3.2 } })).status).toBe(200);
    expect((await call(bookingPOST, "POST", `/api/v1/shipments/${awb}/booking`, { key, params, body: { bookingRef: "BK-1" } })).status).toBe(200); // same reference again is fine
    expect((await call(bookingPOST, "POST", `/api/v1/shipments/${awb}/booking`, { key, params, body: { bookingRef: "BK-2" } })).json?.error?.code).toBe("bookingDuplicate");

    const t = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 8, minutes)).toISOString();
    const events = [
      { externalEventId: "E-1", status: "IN_TRANSIT", location: "Dili hub", occurredAt: t(0) },
      { externalEventId: "E-2", status: "OUT_FOR_DELIVERY", occurredAt: t(30) },
    ];
    const first = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key, params, body: { events } });
    expect(first.json?.data).toEqual({ accepted: 2, duplicates: 0, status: "OUT_FOR_DELIVERY" });
    const repeat = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key, params, body: { events } });
    expect(repeat.json?.data).toEqual({ accepted: 0, duplicates: 2, status: "OUT_FOR_DELIVERY" });

    const delivered = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key, params, body: { events: [{ externalEventId: "E-3", status: "DELIVERED", occurredAt: t(90) }], podSignedBy: "Maria" } });
    expect(delivered.json?.data.status).toBe("DELIVERED");
    expect((await db.salesOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("DELIVERED");

    // A late, out-of-order event cannot move a delivered shipment backwards.
    const late = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key, params, body: { events: [{ externalEventId: "E-0", status: "IN_TRANSIT", occurredAt: t(-60) }] } });
    expect(late.json?.data).toMatchObject({ accepted: 1, status: "DELIVERED" });
    const view = await call(shipmentGET, "GET", `/api/v1/shipments/${awb}`, { key, params });
    expect(view.json?.data).toMatchObject({ status: "DELIVERED", tmsBookingRef: "BK-1" });
    expect(view.json?.data.events.map((e: { externalEventId: string }) => e.externalEventId)).toEqual(["E-0", "E-1", "E-2", "E-3"]);
    expect((await call(shipmentGET, "GET", "/api/v1/shipments/AWB-NOPE", { key, params: { awb: "AWB-NOPE" } })).status).toBe(404);
  });

  it("refuses tracking for a parcel the courier has not received", async () => {
    const key = (await newKey(["tracking:write"], { system: "TMS" })).key;
    const { awb } = await handedOverShipment("LABEL_CREATED");
    const result = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key, params: { awb }, body: { events: [{ externalEventId: "X-1", status: "IN_TRANSIT", occurredAt: new Date().toISOString() }] } });
    expect(result.json?.error?.code).toBe("shipmentNotHandedOver");
  });
});

describe("accounting and ERP feeds", () => {
  it("lets accounting follow journals with a cursor and confirm them exactly once", async () => {
    const entry = await db.$transaction(async (tx) => {
      const gl = await getGlAccounts(tx);
      return createJournalEntry(tx, {
        type: "INVENTORY_ADJUSTMENT", warehouseId: dil.id, warehouseCode: dil.code, referenceType: "MANUAL", referenceId: randomUUID(), referenceNo: "API-TEST",
        description: "API feed test", lines: [{ account: gl.inventory, debit: "5.00" }, { account: gl.adjustment, credit: "5.00" }],
      });
    });
    const key = (await newKey(["journals:read", "journals:write"], { system: "ACCOUNTING" })).key;

    const feed = await call(journalsGET, "GET", "/api/v1/journals?status=PENDING&limit=200", { key });
    expect(feed.status).toBe(200);
    const found = feed.json?.data.items.find((j: { entryNumber: string }) => j.entryNumber === entry.entryNumber);
    expect(found).toMatchObject({ status: "PENDING", total: "5.00" });
    expect(found.lines.map((l: { debit: string; credit: string }) => [l.debit, l.credit])).toEqual([["5.00", "0.00"], ["0.00", "5.00"]]);
    expect((await call(journalsGET, "GET", `/api/v1/journals?cursor=${feed.json?.data.nextCursor}`, { key })).status).toBe(200);
    expect((await call(journalsGET, "GET", "/api/v1/journals?cursor=garbage", { key })).json?.error?.code).toBe("cursorInvalid");

    const params = { entryNumber: entry.entryNumber };
    expect((await call(journalAckPOST, "POST", "/x", { key, params, body: { status: "POSTED" } })).json?.error?.code).toBe("journalReferenceRequired");
    expect((await call(journalAckPOST, "POST", "/x", { key, params, body: { status: "POSTED", externalJournalId: "GL-1001" } })).status).toBe(200);
    expect((await call(journalAckPOST, "POST", "/x", { key, params, body: { status: "POSTED", externalJournalId: "GL-1001" } })).status).toBe(200); // same confirmation again
    expect((await call(journalAckPOST, "POST", "/x", { key, params, body: { status: "POSTED", externalJournalId: "GL-OTHER" } })).status).toBe(409);
    expect((await call(journalAckPOST, "POST", "/x", { key, params, body: { status: "FAILED", failureReason: "late" } })).status).toBe(409); // posted is final
    expect((await call(journalAckPOST, "POST", "/x", { key, params: { entryNumber: "JE-0000-00000" }, body: { status: "POSTED", externalJournalId: "x" } })).status).toBe(404);
    expect(await db.journalEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: "POSTED", externalJournalId: "GL-1001" });
  });

  it("serves requisitions, receipts and valuation as paged feeds", async () => {
    const key = (await newKey(["requisitions:read", "receipts:read", "valuation:read"], { system: "ERP" })).key;
    for (const [handler, path] of [[requisitionsGET, "/api/v1/requisitions"], [receiptsGET, "/api/v1/receipts"], [valuationGET, "/api/v1/valuation"]] as const) {
      const result = await call(handler, "GET", `${path}?limit=5`, { key });
      expect(result.status, path).toBe(200);
      expect(Array.isArray(result.json?.data.items), path).toBe(true);
    }
    expect((await call(requisitionsGET, "GET", "/api/v1/requisitions?status=BOGUS", { key })).status).toBe(422);
    expect((await call(valuationGET, "GET", "/api/v1/valuation?limit=1000", { key })).status).toBe(422);
  });

  it("serves a document again when it changes (the feed follows updatedAt, not creation)", async () => {
    const entry = await db.$transaction(async (tx) => {
      const gl = await getGlAccounts(tx);
      return createJournalEntry(tx, {
        type: "INVENTORY_ADJUSTMENT", warehouseId: dil.id, warehouseCode: dil.code, referenceType: "MANUAL", referenceId: randomUUID(), referenceNo: "API-REDELIVER",
        description: "feed re-delivery test", lines: [{ account: gl.inventory, debit: "2.00" }, { account: gl.adjustment, credit: "2.00" }],
      });
    });
    const key = (await newKey(["journals:read", "journals:write"], { system: "ACCOUNTING" })).key;
    const before = await db.journalEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { updatedAt: true } });
    const cursor = encodeCursor(before.updatedAt, entry.id);

    const quiet = await call(journalsGET, "GET", `/api/v1/journals?limit=200&cursor=${cursor}`, { key });
    expect(quiet.json?.data.items.some((j: { entryNumber: string }) => j.entryNumber === entry.entryNumber)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    await call(journalAckPOST, "POST", "/x", { key, params: { entryNumber: entry.entryNumber }, body: { status: "POSTED", externalJournalId: "GL-2002" } });
    const again = await call(journalsGET, "GET", `/api/v1/journals?limit=200&cursor=${cursor}`, { key });
    const found = again.json?.data.items.find((j: { entryNumber: string }) => j.entryNumber === entry.entryNumber);
    expect(found).toMatchObject({ status: "POSTED", externalJournalId: "GL-2002" });
  });
});

describe("review regressions", () => {
  async function restrictedKey(scopes: ApiScope[], channels: string[]) {
    return createApiKey(admin, { businessUnitId: vrkId, name: `API restricted ${randomUUID().slice(0, 8)}`, system: "MARKETPLACE", scopes, rateLimitPerMinute: 1_000, expiresAt: null, allowedChannels: channels });
  }

  it("keeps a channel-restricted key inside its channels (orders, stock and shipments)", async () => {
    const mkt = await restrictedKey(["orders:write", "orders:read", "stock:read", "shipments:read"], ["MKT-TL"]);
    const open = (await newKey(["orders:write", "orders:read"])).key;

    // Another channel's order cannot be placed, read or cancelled with this key.
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: mkt.key, body: orderBody({ channel: "WEB-TL" }) })).status).toBe(403);
    const web = orderBody({ channel: "WEB-TL" });
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: open, body: web })).status).toBe(201);
    const params = { externalOrderId: web.externalOrderId };
    // Reading or cancelling it looks exactly like an order that does not exist.
    expect((await call(orderGET, "GET", `/api/v1/orders/${web.externalOrderId}?channel=WEB-TL`, { key: mkt.key, params })).status).toBe(404);
    expect((await call(orderCancelPOST, "POST", `/api/v1/orders/${web.externalOrderId}/cancel`, { key: mkt.key, params, body: { channel: "WEB-TL", reason: "not mine" } })).status).toBe(404);
    expect((await db.salesOrder.findFirstOrThrow({ where: { externalOrderId: web.externalOrderId } })).status).not.toBe("CANCELLED");
    // Its own channel works.
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: mkt.key, body: orderBody() })).status).toBe(201);

    // Stock: asks as its only channel, never sees warehouse totals, cannot ask as another channel.
    const stock = await call(stockGET, "GET", "/api/v1/stock?warehouse=DIL&limit=5", { key: mkt.key });
    expect(stock.status).toBe(200);
    for (const item of stock.json?.data.items) expect([item.onHand, item.available]).toEqual([null, null]);
    expect((await call(stockGET, "GET", "/api/v1/stock?channel=WEB-TL&warehouse=DIL", { key: mkt.key })).status).toBe(403);

    // A key allowed for two channels must say which one it asks as.
    const two = await restrictedKey(["stock:read"], ["MKT-TL", "WEB-TL"]);
    expect((await call(stockGET, "GET", "/api/v1/stock?warehouse=DIL", { key: two.key })).json?.error?.code).toBe("channelRequired");
    expect((await call(stockGET, "GET", "/api/v1/stock?channel=WEB-TL&warehouse=DIL&limit=1", { key: two.key })).status).toBe(200);
  });

  it("hides another channel's parcel, refuses CANCELLED and future tracking", async () => {
    const web = await restrictedKey(["shipments:read", "shipments:write", "tracking:write"], ["WEB-TL"]);
    const full = (await newKey(["tracking:write"], { system: "TMS" })).key;
    const channel = await db.salesChannel.findFirstOrThrow({ where: { code: "MKT-TL" } });
    const courier = await db.courier.findFirstOrThrow({ where: { code: "DILI-EXP" } });
    const sku = await db.sku.findFirstOrThrow({ where: { code: "PCA-TPA-100" } });
    const uid = randomUUID().slice(0, 8);
    const order = await db.salesOrder.create({
      data: { orderNumber: `SO-RR-${uid}`, salesChannelId: channel.id, externalOrderId: `RR-${uid}`, warehouseId: dil.id, status: "SHIPPED", orderedAt: new Date(), slaDueAt: new Date(), customerName: "T", shipToName: "T", shipToLine1: "Rua", lines: { create: [{ lineNo: 1, skuId: sku.id, qtyOrdered: 1 }] } },
    });
    const awb = `AWB-RR-${uid}`.toUpperCase();
    await db.shipment.create({ data: { shipmentNumber: `SH-RR-${uid}`, warehouseId: dil.id, salesOrderId: order.id, courierId: courier.id, status: "HANDED_OVER", awbNumber: awb, handedOverAt: new Date() } });
    const params = { awb };

    expect((await call(shipmentGET, "GET", `/api/v1/shipments/${awb}`, { key: web.key, params })).status).toBe(404);
    expect((await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key: web.key, params, body: { events: [{ externalEventId: "R-1", status: "IN_TRANSIT", occurredAt: new Date().toISOString() }] } })).status).toBe(404);
    expect((await call(bookingPOST, "POST", `/api/v1/shipments/${awb}/booking`, { key: web.key, params, body: { bookingRef: "NOT-MINE" } })).status).toBe(404);
    expect(await db.shipmentTrackingEvent.count({ where: { shipment: { awbNumber: awb } } })).toBe(0);
    expect((await db.shipment.findFirstOrThrow({ where: { awbNumber: awb } })).tmsBookingRef).toBeNull();

    const cancelled = await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key: full, params, body: { events: [{ externalEventId: "R-2", status: "CANCELLED", occurredAt: new Date().toISOString() }] } });
    expect(cancelled.status).toBe(400);
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    expect((await call(trackingPOST, "POST", `/api/v1/shipments/${awb}/tracking`, { key: full, params, body: { events: [{ externalEventId: "R-3", status: "IN_TRANSIT", occurredAt: future }] } })).json?.error?.code).toBe("trackingDateInvalid");
    expect((await db.shipment.findFirstOrThrow({ where: { awbNumber: awb } })).status).toBe("HANDED_OVER"); // nothing was recorded
  });

  it("limits ATP to the asked warehouse and the SKU's minimum remaining shelf life", async () => {
    const erp = (await newKey(["skus:write"], { system: "ERP" })).key;
    const code = `SHL-${randomUUID().slice(0, 8).toUpperCase()}`;
    await call(skusPOST, "POST", "/api/v1/skus", { key: erp, body: { code, externalId: `e-${code}`, name: "Shelf life widget", categoryCode: "GRO", minRemainingShelfLifeDays: 10 } });
    const sku = await db.sku.findFirstOrThrow({ where: { code }, include: { batches: true } });
    const fresh = sku.batches[0]!;
    const shortLived = await db.batch.create({ data: { skuId: sku.id, batchNo: "SHORT", expiryDate: dateOnlyFromToday(3) } }); // not expired, but too close for a 10-day promise
    await db.$transaction(async (tx) => {
      for (const [batchId, qty] of [[fresh.id, 6], [shortLived.id, 4]] as const) {
        await postMovement(tx, { warehouseId: dil.id, binId: bin.id, skuId: sku.id, batchId, status: "AVAILABLE", qty, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL" });
      }
    });
    const key = (await newKey(["stock:read"])).key;
    const dili = await call(stockGET, "GET", `/api/v1/stock?warehouse=DIL&sku=${code}`, { key });
    expect(dili.json?.data.items).toEqual([{ sku: code, externalSku: null, onHand: "6", available: "6", atp: "6" }]);

    const other = await db.warehouse.findFirst({ where: { isActive: true, code: { not: "DIL" } }, select: { code: true } });
    if (other) expect((await call(stockGET, "GET", `/api/v1/stock?warehouse=${other.code}&sku=${code}`, { key })).json?.data.items[0]?.atp).toBe("0");
  });

  it("announces ATP changes to the channels once (stock.atp_changed) and not again until the quantity moves", async () => {
    const erp = (await newKey(["skus:write"], { system: "ERP" })).key;
    const code = `PUB-${randomUUID().slice(0, 8).toUpperCase()}`;
    await call(skusPOST, "POST", "/api/v1/skus", { key: erp, body: { code, externalId: `e-${code}`, name: "Announced widget", categoryCode: "GRO" } });
    const sku = await db.sku.findFirstOrThrow({ where: { code }, include: { batches: true } });
    const channel = await db.salesChannel.findFirstOrThrow({ where: { code: "WEB-TL" } });
    const listing = await db.channelListing.create({ data: { salesChannelId: channel.id, skuId: sku.id, externalSku: `WEB-${code}` } });
    // The publisher reads the channel's default warehouse, so stock goes where it looks (first active warehouse by code).
    const home = await db.warehouse.findFirstOrThrow({ where: { isActive: true }, orderBy: { code: "asc" } });
    const homeBin = home.id === dil.id ? bin : await db.bin.findFirstOrThrow({ where: { warehouseId: home.id, status: "ACTIVE", zone: { type: "STORAGE", isActive: true } } });
    await db.$transaction(async (tx) => {
      await postMovement(tx, { warehouseId: home.id, binId: homeBin.id, skuId: sku.id, batchId: sku.batches[0]!.id, status: "AVAILABLE", qty: 8, type: "ADJUSTMENT_IN", reason: "OPENING_BALANCE", referenceType: "MANUAL" });
    });

    const mentions = async () => {
      const events = await db.outboxEvent.findMany({ where: { eventType: "stock.atp_changed", aggregateId: channel.id }, orderBy: { createdAt: "desc" }, take: 50 });
      return events.filter((e) => JSON.stringify(e.payload).includes(`WEB-${code}`));
    };
    // Two workers publishing at the same moment must not announce the same change twice.
    const [one, two] = await Promise.all([publishAtpChanges(), publishAtpChanges()]);
    const first = { changes: one.changes + two.changes };
    expect(first.changes).toBeGreaterThanOrEqual(1);
    const sent = await mentions();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({ channel: "WEB-TL", changes: expect.arrayContaining([expect.objectContaining({ sku: code, externalSku: `WEB-${code}`, atp: "8", previous: null })]) });
    expect((await db.channelListing.findUniqueOrThrow({ where: { id: listing.id } })).lastPushedQty?.toString()).toBe("8");

    await publishAtpChanges();
    expect(await mentions()).toHaveLength(1); // unchanged: nothing more announced

    await db.stockBalance.updateMany({ where: { skuId: sku.id, warehouseId: home.id }, data: { qtyAllocated: 3 } });
    await publishAtpChanges();
    const after = await mentions();
    expect(after).toHaveLength(2);
    expect(JSON.stringify(after[0]!.payload)).toContain('"atp":"5"');
  });

  it("rejects NUL characters and a body that grows past the cap without a Content-Length", async () => {
    const key = (await newKey(["orders:write"])).key;
    const nul = await call(ordersPOST, "POST", "/api/v1/orders", { key, raw: JSON.stringify({ ...orderBody(), notes: "a\u0000b" }) });
    expect(nul.status).toBe(400);
    expect(nul.json?.error?.code).toBe("invalid_json");
    const escaped = await call(ordersPOST, "POST", "/api/v1/orders", { key, raw: '{"notes":"a\\u0000b"}' });
    expect(escaped.status).toBe(400);

    // Chunked upload: 12 × 100 KB with no declared length is cut off at the cap.
    const chunk = new TextEncoder().encode("x".repeat(100_000));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ < 12) controller.enqueue(chunk); else controller.close(); } });
    const request = new NextRequest("http://localhost/api/v1/orders", {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: stream, duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);
    const response = await (ordersPOST as unknown as Handler)(request, { params: Promise.resolve({} as never) });
    expect(response.status).toBe(413);
  });

  it("counts failed sign-ins per caller address and answers 429 after the allowance", async () => {
    const ip = `198.51.100.${10 + Math.floor(Math.random() * 200)}`;
    const statuses: number[] = [];
    for (let i = 0; i < 122; i++) statuses.push((await call(stockGET, "GET", "/api/v1/stock", { key: "garbage", headers: { "x-forwarded-for": ip } })).status);
    expect(statuses.slice(0, 120).every((s) => s === 401)).toBe(true);
    expect(statuses[121]).toBe(429);
    // A different address is unaffected.
    expect((await call(stockGET, "GET", "/api/v1/stock", { key: "garbage", headers: { "x-forwarded-for": "198.51.100.1" } })).status).toBe(401);
  });

  it("updates only the SKU fields the request names, and refuses an order date outside the accepted window", async () => {
    const key = (await newKey(["skus:write"], { system: "ERP" })).key;
    const code = `PRT-${randomUUID().slice(0, 8).toUpperCase()}`;
    const base = { code, externalId: `e-${code}`, name: "Partial widget", categoryCode: "GRO" };
    await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...base, listPrice: 9.5, standardCost: 4.25, brand: "Acme", barcodes: [{ barcode: `77${Date.now()}`, packQty: 1 }] } });
    const created = await db.sku.findFirstOrThrow({ where: { code }, include: { barcodes: true } });

    const renamed = await call(skusPOST, "POST", "/api/v1/skus", { key, body: { ...base, name: "Renamed widget" } }); // price, cost, brand and barcodes omitted
    expect(renamed.status).toBe(200);
    const after = await db.sku.findFirstOrThrow({ where: { code }, include: { barcodes: true } });
    expect(after.name).toBe("Renamed widget");
    expect(after.listPrice?.toString()).toBe(created.listPrice?.toString());
    expect(after.standardCost?.toString()).toBe(created.standardCost?.toString());
    expect(after.brand).toBe("Acme");
    expect(after.barcodes.map((b) => b.barcode)).toEqual(created.barcodes.map((b) => b.barcode));

    const orders = (await newKey(["orders:write"])).key;
    const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: orders, body: orderBody({ orderedAt: old }) })).json?.error?.code).toBe("orderDateInvalid");
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: orders, body: orderBody({ orderedAt: future }) })).json?.error?.code).toBe("orderDateInvalid");
    expect((await call(ordersPOST, "POST", "/api/v1/orders", { key: orders, body: orderBody({ orderedAt: new Date(Date.now() - 3_600_000).toISOString() }) })).status).toBe(201);
  });
});
