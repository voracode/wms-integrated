/**
 * Analytics against a real PostgreSQL: the overview, labor KPIs and ABC analysis for a warehouse of their own, so the
 * figures can be asserted exactly whatever the other suites left in the shared test database.
 *
 *   npm run test:integration
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createJournalEntry, getGlAccounts } from "../../accounting";
import { getDb } from "../../db";
import { toDiliDateKey } from "../../datetime";
import type { Actor } from "../../domain";
import { applyAbcClassification, getAbcReport } from "../abc";
import { getLaborReport } from "../labor";
import { getAnalyticsOverview } from "../overview";
import { presetPeriod } from "../period";

const db = getDb();
const DAY = 86_400_000;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

let wh: { id: string; code: string };
let other: { id: string };
let skuA: { id: string; code: string };
let skuB: { id: string; code: string };
let admin: Actor;
let operator: Actor;
let op1: { id: string };
let op2: { id: string };
const uid = randomUUID().slice(0, 6).toUpperCase();
const period = presetPeriod(7);

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

beforeAll(async () => {
  wh = await db.warehouse.create({ data: { code: `ANL-${uid}`, name: `Analytics test ${uid}` }, select: { id: true, code: true } });
  other = await db.warehouse.create({ data: { code: `ANX-${uid}`, name: `Analytics other ${uid}` }, select: { id: true } });
  const category = await db.skuCategory.findUniqueOrThrow({ where: { code: "GRO" } });
  [skuA, skuB] = await Promise.all([
    db.sku.create({ data: { code: `ANL-A-${uid}`, name: "Analytics A", categoryId: category.id, source: "MANUAL", standardCost: 10 }, select: { id: true, code: true } }),
    db.sku.create({ data: { code: `ANL-B-${uid}`, name: "Analytics B", categoryId: category.id, source: "MANUAL", standardCost: 1 }, select: { id: true, code: true } }),
  ]);
  admin = await actorFor("admin@wms.local");
  operator = await actorFor("operator1@wms.local");
  [op1, op2] = [await db.user.findUniqueOrThrow({ where: { email: "operator1@wms.local" }, select: { id: true } }), await db.user.findUniqueOrThrow({ where: { email: "operator2@wms.local" }, select: { id: true } })];

  const channel = await db.salesChannel.findFirstOrThrow({ where: { code: "MKT-TL" } });
  const order = (n: number, over: Record<string, unknown>, lines: { skuId: string; ordered: number; shipped: number }[]) =>
    db.salesOrder.create({
      data: {
        orderNumber: `SO-ANL-${uid}-${n}`, salesChannelId: channel.id, externalOrderId: `ANL-${uid}-${n}`, warehouseId: wh.id, customerName: "T", shipToName: "T", shipToLine1: "Rua",
        status: "SHIPPED", orderedAt: hoursAgo(72), slaDueAt: hoursAgo(24), ...over,
        lines: { create: lines.map((l, i) => ({ lineNo: i + 1, skuId: l.skuId, qtyOrdered: l.ordered, qtyAllocated: l.shipped, qtyPicked: l.shipped, qtyPacked: l.shipped, qtyShipped: l.shipped })) },
      },
    });
  // On time: ordered 72 h ago, shipped 48 h ago (24 h cycle), due 24 h ago.
  await order(1, { orderedAt: hoursAgo(72), shippedAt: hoursAgo(48), slaDueAt: hoursAgo(24) }, [{ skuId: skuA.id, ordered: 10, shipped: 10 }]);
  // Late and partial: shipped 24 h ago (48 h cycle) after its deadline 36 h ago, 5 of 10 units.
  await order(2, { orderedAt: hoursAgo(72), shippedAt: hoursAgo(24), slaDueAt: hoursAgo(36) }, [{ skuId: skuB.id, ordered: 10, shipped: 5 }]);
  await order(3, { status: "CANCELLED", orderedAt: hoursAgo(40), cancelledAt: hoursAgo(39), slaDueAt: hoursAgo(10) }, [{ skuId: skuA.id, ordered: 3, shipped: 0 }]);
  await order(4, { status: "PENDING", orderedAt: hoursAgo(2), slaDueAt: hoursAgo(1) }, [{ skuId: skuA.id, ordered: 1, shipped: 0 }]);
  // Another warehouse's order must never show up in `wh`'s figures.
  await db.salesOrder.create({
    data: { orderNumber: `SO-ANX-${uid}`, salesChannelId: channel.id, externalOrderId: `ANX-${uid}`, warehouseId: other.id, customerName: "T", shipToName: "T", shipToLine1: "Rua", status: "SHIPPED", orderedAt: hoursAgo(30), shippedAt: hoursAgo(20), slaDueAt: hoursAgo(5), lines: { create: [{ lineNo: 1, skuId: skuA.id, qtyOrdered: 100, qtyAllocated: 100, qtyPicked: 100, qtyPacked: 100, qtyShipped: 100 }] } },
  });

  await db.rma.create({ data: { rmaNumber: `RMA-ANL-${uid}`, warehouseId: wh.id, reason: "DEFECTIVE", customerName: "T" } });

  // Inbound: one receipt on time (expected tomorrow), one late (expected last week); 20 received, 2 damaged.
  const supplier = await db.supplier.findFirstOrThrow({ where: { isActive: true } });
  const batchA = await db.batch.create({ data: { skuId: skuA.id, batchNo: `ANL-${uid}` }, select: { id: true } });
  for (const [n, expectedOffsetDays] of [[1, 1], [2, -7]] as const) {
    const po = await db.purchaseOrder.create({
      data: { poNumber: `PO-ANL-${uid}-${n}`, supplierId: supplier.id, warehouseId: wh.id, orderDate: new Date(Date.UTC(2026, 0, 1)), expectedDate: new Date(Date.parse(`${toDiliDateKey(new Date())}T00:00:00Z`) + expectedOffsetDays * DAY) },
    });
    await db.goodsReceipt.create({
      data: {
        grnNumber: `GRN-ANL-${uid}-${n}`, warehouseId: wh.id, purchaseOrderId: po.id, supplierId: supplier.id, receivedAt: hoursAgo(5), completedAt: hoursAgo(1),
        lines: { create: [{ lineNo: 1, skuId: skuA.id, batchId: batchA.id, qtyReceived: 10, qtyDamaged: 1, unitCost: 1 }] },
      },
    });
  }

  // Counting: three approved lines, two exact, one short by 1.
  const bins = await db.bin.findMany({ take: 3, select: { id: true } });
  const count = await db.stockCount.create({ data: { countNumber: `CNT-ANL-${uid}`, warehouseId: wh.id, status: "APPROVED", approvedAt: hoursAgo(3) } });
  await db.stockCountLine.createMany({
    data: bins.map((b, i) => ({ stockCountId: count.id, binId: b.id, skuId: skuA.id, batchId: batchA.id, snapshotQty: 10, countedQty: i === 2 ? 9 : 10, varianceQty: i === 2 ? -1 : 0, varianceValue: i === 2 ? -10 : 0, status: "VERIFIED" as const })),
  });

  // Labor: operator 1 picked (2 timed tasks, 80 units, 1 error); operator 2 packed one untimed task of 10 units.
  const at = hoursAgo(6);
  await db.laborLog.createMany({
    data: [
      { userId: op1.id, warehouseId: wh.id, activity: "PICKING", startedAt: at, endedAt: at, durationSeconds: 1800, units: 50, errors: 1 },
      { userId: op1.id, warehouseId: wh.id, activity: "PICKING", startedAt: at, endedAt: at, durationSeconds: 1800, units: 30, errors: 0 },
      { userId: op2.id, warehouseId: wh.id, activity: "PACKING", startedAt: at, units: 10, errors: 0 },
      { userId: op1.id, warehouseId: other.id, activity: "PICKING", startedAt: at, endedAt: at, durationSeconds: 60, units: 999, errors: 9 },
    ],
  });
});

afterAll(async () => {
  // These warehouses must not stay "active": other suites pick the first active warehouse by code.
  await db.warehouse.updateMany({ where: { id: { in: [wh.id, other.id] } }, data: { isActive: false } });
  await db.$disconnect();
});

describe("overview", () => {
  it("counts orders, SLA, cycle time and fill rate for the warehouses in scope only", async () => {
    const data = await getAnalyticsOverview([wh.id], period, { finance: false });
    expect(data.orders).toMatchObject({ created: 4, cancelled: 1, shipped: 2, previousCreated: 0, createdChange: null, onTimePercent: 50, avgCycleHours: 36, medianCycleHours: 36, fillRatePercent: 75 });
    expect(data.orders.backlog).toEqual({ open: 1, breached: 1 });
    expect(data.orders.daily).toHaveLength(7);
    expect(data.orders.daily.reduce((n, d) => n + d.created, 0)).toBe(4);
    expect(data.orders.daily.reduce((n, d) => n + d.shipped, 0)).toBe(2);
    expect(data.orders.daily.find((d) => d.day === toDiliDateKey(hoursAgo(48)))?.shipped).toBeGreaterThanOrEqual(1);
    expect(data.orders.byChannel).toEqual([{ code: "MKT-TL", name: expect.any(String), orders: 4 }]);
    expect(data.topSkus.map((s) => [s.code, s.units])).toEqual([[skuA.code, 10], [skuB.code, 5]]);
    expect(data.returns).toEqual({ requested: 1, ratePercent: 50 });
  });

  it("measures inbound punctuality and rejects, and count accuracy", async () => {
    const data = await getAnalyticsOverview([wh.id], period, { finance: false });
    expect(data.inbound).toEqual({ receipts: 2, units: 20, onTimePercent: 50, rejectPercent: 10 });
    expect(data.accuracy).toMatchObject({ countedLines: 3, exactLines: 2, accuracyPercent: 66.7, absVarianceValue: null });
  });

  it("shows money only to callers who may see it", async () => {
    const without = await getAnalyticsOverview([wh.id], period, { finance: false });
    expect(without.finance).toBeNull();
    expect(without.accuracy.absVarianceValue).toBeNull();
    const withMoney = await getAnalyticsOverview([wh.id], period, { finance: true });
    expect(withMoney.accuracy.absVarianceValue).toBe("10.00");
    expect(withMoney.finance).toMatchObject({ stockValue: "0.00", cogs: "0.00", annualisedTurnover: null, daysOfSupply: null });
  });

  it("nets returns off the cost of goods sold", async () => {
    const book = (referenceType: "SHIPMENT" | "RMA", amount: string, debit: "inventory" | "cogs") =>
      db.$transaction(async (tx) => {
        const gl = await getGlAccounts(tx);
        return createJournalEntry(tx, {
          type: "COGS", warehouseId: wh.id, warehouseCode: wh.code, referenceType, referenceId: randomUUID(), referenceNo: `ANL-${referenceType}`, description: "analytics test",
          lines: debit === "cogs" ? [{ account: gl.cogs, debit: amount }, { account: gl.inventory, credit: amount }] : [{ account: gl.inventory, debit: amount }, { account: gl.cogs, credit: amount }],
        });
      });
    await book("SHIPMENT", "100.00", "cogs");
    await book("RMA", "20.00", "inventory"); // a return: same journal type, positive amount, books cost back into stock
    const data = await getAnalyticsOverview([wh.id], period, { finance: true });
    expect(data.finance?.cogs).toBe("80.00"); // not 120.00
  });

  it("is empty, not broken, for a warehouse with no activity or no warehouse at all", async () => {
    const elsewhere = await getAnalyticsOverview([other.id], period, { finance: true });
    expect(elsewhere.orders).toMatchObject({ created: 1, shipped: 1 }); // its own order, not the other warehouse's four
    const quiet = await getAnalyticsOverview([other.id], presetPeriod(1, new Date(Date.now() - 30 * DAY)), { finance: true });
    expect(quiet.orders.created).toBe(0);
    const nobody = await getAnalyticsOverview([], period, { finance: true });
    expect(nobody.orders).toMatchObject({ created: 0, shipped: 0, onTimePercent: null, avgCycleHours: null, fillRatePercent: null });
    expect(nobody.topSkus).toEqual([]);
  });
});

describe("labor KPIs", () => {
  it("rates speed over timed work and ranks people by units", async () => {
    const report = await getLaborReport([wh.id], period);
    expect(report.totals).toMatchObject({ tasks: 3, units: 90, seconds: 3600, timedTasks: 2, errors: 1 });
    expect(report.byActivity.map((a) => [a.activity, a.tasks, a.unitsPerHour])).toEqual([["PICKING", 2, 80], ["PACKING", 1, null]]);
    expect(report.byActivity[0]).toMatchObject({ secondsPerTask: 1800, errorsPer100Units: 1.3 });
    expect(report.byUser.map((u) => [u.userId, u.units])).toEqual([[op1.id, 80], [op2.id, 10]]);
    expect(report.byUser[0]!.activities.PICKING).toMatchObject({ tasks: 2, unitsPerHour: 80 });
    expect(report.daily.reduce((h, d) => h + d.hours, 0)).toBeCloseTo(1, 2);
    expect(report.daily.reduce((u, d) => u + d.units, 0)).toBe(90);
  });

  it("filters by activity and person, and never mixes in another warehouse", async () => {
    const picking = await getLaborReport([wh.id], period, { activity: "PICKING" });
    expect(picking.byUser).toHaveLength(1);
    expect(picking.totals.units).toBe(80);
    const mine = await getLaborReport([wh.id], period, { userId: op2.id });
    expect(mine.byActivity.map((a) => a.activity)).toEqual(["PACKING"]);
    const elsewhere = await getLaborReport([other.id], period);
    expect(elsewhere.totals.units).toBe(999);
    expect((await getLaborReport([], period)).totals.tasks).toBe(0);
  });
});

describe("ABC analysis", () => {
  it("ranks SKUs by shipped value and stores the classes only for people who may edit master data", async () => {
    const report = await getAbcReport([wh.id], period);
    const a = report.rows.find((r) => r.id === skuA.id)!;
    const b = report.rows.find((r) => r.id === skuB.id)!;
    expect([a.units, a.unitCost, a.value, a.abc]).toEqual([10, 10, 100, "A"]);
    expect([b.units, b.unitCost, b.value, b.abc]).toEqual([5, 1, 5, "C"]); // 95.2 % already covered before it
    expect(a.rank).toBe(1);
    expect(report.summary.A.share).toBe(95.2);
    expect(report.summary.A.skus + report.summary.B.skus + report.summary.C.skus).toBe(report.rows.length);

    // Storing the classes is catalog-wide: operators cannot, and neither can a manager who sees only some warehouses.
    await expect(applyAbcClassification(operator, period)).rejects.toMatchObject({ code: "forbidden" });
    const slice = { ...admin, role: "WAREHOUSE_MANAGER" as const, allWarehouses: false, warehouseIds: [wh.id] };
    await expect(applyAbcClassification(slice, period)).rejects.toMatchObject({ code: "forbidden" });
    expect((await db.sku.findUniqueOrThrow({ where: { id: skuA.id } })).abcClass).toBeNull();

    // The stored class comes from ALL active warehouses (other suites ship from DIL and BCU too), so compare with that report.
    const everywhere = await getAbcReport((await db.warehouse.findMany({ where: { isActive: true }, select: { id: true } })).map((w) => w.id), period);
    const applied = await applyAbcClassification(admin, period);
    expect(applied.updated).toBeGreaterThanOrEqual(2);
    for (const sku of [skuA, skuB]) {
      const row = await db.sku.findUniqueOrThrow({ where: { id: sku.id } });
      expect(row.abcClass).toBe(everywhere.rows.find((r) => r.id === sku.id)!.abc);
      expect(row.abcClassifiedAt).not.toBeNull();
    }
    expect((await applyAbcClassification(admin, period)).updated).toBe(0); // nothing left to change
    expect(await db.auditLog.count({ where: { action: "analytics.abc_apply", userId: admin.id } })).toBeGreaterThanOrEqual(2);
  });
});
