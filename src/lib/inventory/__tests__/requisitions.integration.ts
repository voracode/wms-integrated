/**
 * Reorder requisitions against a real PostgreSQL: drafting by supplier, never twice for a SKU, approval that tells the
 * ERP, cancellation that lets a SKU be drafted again, and the ERP's acknowledgement.
 *
 *   npm run test:integration
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDb } from "../../db";
import { DomainError, type Actor } from "../../domain";
import type { ApiPrincipal } from "../../integration/api/auth";
import { acknowledgeRequisition } from "../../integration/api/services";

/** An ERP key of the unit that owns the seeded DIL warehouse. */
async function erp(): Promise<ApiPrincipal> {
  const dil = await getDb().warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { businessUnitId: true } });
  return { keyId: "test", name: "test", system: "ERP", businessUnitId: dil.businessUnitId, businessUnitCode: "VRK", scopes: [], channels: [], rateLimitPerMinute: 0 };
}
import { approveRequisition, cancelRequisition, draftRequisitions, rejectRequisition, reorderSuggestions } from "../requisitions";

const db = getDb();
let manager: Actor;
let operator: Actor;
let dil: { id: string };

async function actorFor(email: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({ where: { email }, include: { warehouseAccess: true } });
  return { id: user.id, email: user.email, role: user.role, allWarehouses: user.allWarehouses, warehouseIds: user.warehouseAccess.map((a) => a.warehouseId) };
}

async function rejects(promise: Promise<unknown>, code: string) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error, `expected DomainError ${code}`).toBeInstanceOf(DomainError);
  expect((error as DomainError).code).toBe(code);
}

beforeAll(async () => {
  [manager, operator] = [await actorFor("manager@wms.local"), await actorFor("operator1@wms.local")];
  dil = await db.warehouse.findUniqueOrThrow({ where: { code: "DIL" }, select: { id: true } });
  await db.purchaseRequisition.updateMany({ where: { warehouseId: dil.id, status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "SENT_TO_ERP"] } }, data: { status: "CANCELLED" } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("requisitions", () => {
  it("drafts one requisition per supplier, never requisitions a SKU twice, and only for people who may approve", async () => {
    await rejects(draftRequisitions(dil.id, operator), "forbidden");

    const due = await reorderSuggestions(db, dil.id);
    expect(due.length).toBeGreaterThan(0); // an almost empty test warehouse: everything with a reorder point is due

    const first = await draftRequisitions(dil.id, manager);
    expect(first.lines).toBe(due.length);
    expect(first.requisitions).toBeGreaterThan(0);

    const drafted = await db.purchaseRequisition.findMany({ where: { warehouseId: dil.id, status: "DRAFT" }, include: { lines: true } });
    expect(drafted).toHaveLength(first.requisitions);
    const skuIds = drafted.flatMap((pr) => pr.lines.map((l) => l.skuId));
    expect(new Set(skuIds).size).toBe(skuIds.length); // no SKU on two requisitions
    expect(skuIds.length).toBe(first.lines);
    expect(drafted.every((pr) => pr.trigger === "REORDER_POINT" && pr.prNumber.startsWith("PR-DIL-"))).toBe(true);
    // Every line of a requisition belongs to that requisition's supplier.
    for (const pr of drafted.filter((p) => p.supplierId)) {
      const preferred = await db.skuSupplier.findMany({ where: { skuId: { in: pr.lines.map((l) => l.skuId) }, isPreferred: true }, select: { supplierId: true } });
      expect(new Set(preferred.map((p) => p.supplierId))).toEqual(new Set([pr.supplierId]));
    }

    // Running it again (a button and an hourly job) drafts nothing new.
    expect(await draftRequisitions(dil.id, manager)).toEqual({ requisitions: 0, lines: 0 });
    expect(await draftRequisitions(dil.id, null)).toEqual({ requisitions: 0, lines: 0 }); // the worker needs no user
    // Two runs at the same instant also cannot both requisition a SKU.
    await db.purchaseRequisition.updateMany({ where: { warehouseId: dil.id, status: "DRAFT" }, data: { status: "CANCELLED" } });
    const both = await Promise.all([draftRequisitions(dil.id, manager), draftRequisitions(dil.id, null)]);
    expect(both.reduce((n, r) => n + r.lines, 0)).toBe(due.length);
  });

  it("approval notifies the ERP once and fixes the quantities; the ERP's acknowledgement closes the loop", async () => {
    const pr = await db.purchaseRequisition.findFirstOrThrow({ where: { warehouseId: dil.id, status: "DRAFT" }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    const [a, b] = pr.lines;

    await rejects(approveRequisition(operator, pr.id), "forbidden");
    await rejects(approveRequisition(manager, pr.id, { [a!.id]: -1 }), "invalidQuantity");
    await rejects(approveRequisition(manager, pr.id, Object.fromEntries(pr.lines.map((l) => [l.id, 0]))), "requisitionNothingApproved");

    await approveRequisition(manager, pr.id, b ? { [a!.id]: 7, [b.id]: 0 } : { [a!.id]: 7 });
    const approved = await db.purchaseRequisition.findUniqueOrThrow({ where: { id: pr.id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    expect(approved).toMatchObject({ status: "APPROVED", approvedById: manager.id });
    expect(approved.lines[0]!.qtyApproved!.toNumber()).toBe(7);
    if (b) expect(approved.lines[1]!.qtyApproved!.toNumber()).toBe(0);

    const events = await db.outboxEvent.findMany({ where: { aggregateId: pr.id, eventType: "requisition.approved" } });
    expect(events).toHaveLength(1);
    const payload = events[0]!.payload as { prNumber: string; lines: { qty: string }[] };
    expect(payload.prNumber).toBe(pr.prNumber);
    expect(payload.lines.map((l) => l.qty)).toEqual(["7"]); // a zero line is not ordered
    await rejects(approveRequisition(manager, pr.id), "invalidState"); // approved once
    await rejects(cancelRequisition(manager, pr.id), "invalidState"); // and final from here

    // The ERP confirms with its own reference; a second, different reference is refused.
    await rejects(acknowledgeRequisition(manager, await erp(), "PR-NOPE-0000-00000", "X"), "notFound");
    expect(await acknowledgeRequisition(manager, await erp(), pr.prNumber, "ERP-PR-9001")).toEqual({ prNumber: pr.prNumber, status: "SENT_TO_ERP" });
    expect(await acknowledgeRequisition(manager, await erp(), pr.prNumber, "ERP-PR-9001")).toMatchObject({ status: "SENT_TO_ERP" }); // same again is harmless
    await rejects(acknowledgeRequisition(manager, await erp(), pr.prNumber, "ERP-PR-OTHER"), "requisitionReferenceSet");
    expect(await db.purchaseRequisition.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: "SENT_TO_ERP", externalRef: "ERP-PR-9001" });
  });

  it("a cancelled or rejected draft frees its SKUs to be drafted again", async () => {
    const drafts = await db.purchaseRequisition.findMany({ where: { warehouseId: dil.id, status: "DRAFT" }, include: { lines: true } });
    expect(drafts.length).toBeGreaterThanOrEqual(1);
    const [one, two] = drafts;
    await rejects(rejectRequisition(manager, one!.id, "  "), "requisitionReasonRequired");
    await rejectRequisition(manager, one!.id, "Supplier is on holiday");
    if (two) await cancelRequisition(manager, two.id);
    expect(await db.purchaseRequisition.findUniqueOrThrow({ where: { id: one!.id } })).toMatchObject({ status: "REJECTED" });

    const again = await draftRequisitions(dil.id, manager);
    const freed = one!.lines.length + (two?.lines.length ?? 0);
    expect(again.lines).toBe(freed);
  });
});
