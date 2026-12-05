import { describe, expect, it } from "vitest";

import { planAllocation, rankCandidates, type AllocationCandidate, type PlanOptions } from "../allocation";

const TODAY = new Date("2026-12-05T00:00:00Z");
const day = (offset: number) => new Date(TODAY.getTime() + offset * 86_400_000);

let n = 0;
const candidate = (over: Partial<AllocationCandidate> = {}): AllocationCandidate => ({
  balanceId: `bal-${++n}`,
  binId: `bin-${n}`,
  batchId: `batch-${n}`,
  available: 10,
  expiryDate: null,
  receivedAt: day(-30),
  binPickSequence: n,
  binIsPickFace: false,
  ...over,
});

const fefo: PlanOptions = { strategy: "FEFO", today: TODAY };
const fifo: PlanOptions = { strategy: "FIFO", today: TODAY };

describe("determinism", () => {
  it("gives the same plan whatever order identical-looking stock is loaded in", () => {
    // Same lot, same receipt date, same pick sequence and not pick faces: only the balance id can break the tie.
    const stock = ["b", "d", "a", "c"].map((id) => candidate({ balanceId: `bal-${id}`, binId: `bin-${id}`, binPickSequence: 0, batchId: "lot" }));
    const expected = planAllocation(stock, 15, fefo).lines.map((l) => l.balanceId);
    expect(expected).toEqual(["bal-a", "bal-b"]);
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1]]) {
      expect(planAllocation(order.map((i) => stock[i]!), 15, fefo).lines.map((l) => l.balanceId)).toEqual(expected);
      expect(planAllocation(order.map((i) => stock[i]!), 15, fifo).lines.map((l) => l.balanceId)).toEqual(expected);
    }
  });
});

describe("FEFO", () => {
  it("takes the lot that expires first, even if it was received last", () => {
    const lateExpiry = candidate({ expiryDate: day(200), receivedAt: day(-60) });
    const soonExpiry = candidate({ expiryDate: day(20), receivedAt: day(-5) });
    const plan = planAllocation([lateExpiry, soonExpiry], 4, fefo);
    expect(plan.lines.map((l) => l.batchId)).toEqual([soonExpiry.batchId]);
  });

  it("serves dated lots before undated ones", () => {
    const undated = candidate({ expiryDate: null, receivedAt: day(-90) });
    const dated = candidate({ expiryDate: day(300), receivedAt: day(-1) });
    expect(rankCandidates([undated, dated], fefo).map((c) => c.batchId)).toEqual([dated.batchId, undated.batchId]);
  });

  it("breaks an expiry tie by receipt date", () => {
    const older = candidate({ expiryDate: day(50), receivedAt: day(-40) });
    const newer = candidate({ expiryDate: day(50), receivedAt: day(-10) });
    expect(rankCandidates([newer, older], fefo)[0]).toBe(older);
  });
});

describe("FIFO", () => {
  it("takes the oldest received lot first regardless of expiry", () => {
    const oldest = candidate({ receivedAt: day(-80), expiryDate: day(400) });
    const newest = candidate({ receivedAt: day(-2), expiryDate: day(10) });
    expect(planAllocation([newest, oldest], 3, fifo).lines[0]!.batchId).toBe(oldest.batchId);
  });
});

describe("eligibility", () => {
  it("never allocates expired stock (a lot expiring today is still sellable)", () => {
    const expired = candidate({ expiryDate: day(-1) });
    const today = candidate({ expiryDate: day(0) });
    expect(rankCandidates([expired, today], fefo)).toEqual([today]);
  });

  it("honours a minimum remaining shelf life, for dated lots only", () => {
    const freshEnough = candidate({ expiryDate: day(120) });
    const tooShort = candidate({ expiryDate: day(30) });
    const undated = candidate({ expiryDate: null });
    const ranked = rankCandidates([tooShort, freshEnough, undated], { ...fefo, minShelfLifeDays: 90 });
    expect(ranked.map((c) => c.balanceId)).toEqual([freshEnough.balanceId, undated.balanceId]);
  });

  it("ignores balances with nothing available", () => {
    expect(rankCandidates([candidate({ available: 0 }), candidate({ available: 0.0004 })], fefo)).toEqual([]);
  });
});

describe("planning", () => {
  it("spreads a quantity over several balances and reports the shortfall", () => {
    const a = candidate({ available: 6, expiryDate: day(10) });
    const b = candidate({ available: 5, expiryDate: day(20) });
    const plan = planAllocation([b, a], 14, fefo);
    expect(plan.lines.map((l) => [l.balanceId, l.qty])).toEqual([[a.balanceId, 6], [b.balanceId, 5]]);
    expect(plan.allocated).toBe(11);
    expect(plan.shortfall).toBe(3);
  });

  it("empties the pick face before a reserve bin of the same lot", () => {
    const reserve = candidate({ expiryDate: day(40), binPickSequence: 1 });
    const pickFace = candidate({ expiryDate: day(40), binPickSequence: 9, binIsPickFace: true });
    expect(planAllocation([reserve, pickFace], 2, fefo).lines[0]!.binId).toBe(pickFace.binId);
  });

  it("serves whole units from fractional availability, and decimals exactly", () => {
    const fractional = candidate({ available: 2.7 });
    expect(planAllocation([fractional], 5, fifo)).toMatchObject({ allocated: 2, shortfall: 3 });
    // 0.1 + 0.2 style drift must not appear.
    const plan = planAllocation([candidate({ available: 0.1 }), candidate({ available: 0.2 })], 0.3, fifo);
    expect(plan.allocated).toBe(0.3);
    expect(plan.shortfall).toBe(0);
  });

  it("allocates nothing when nothing is eligible", () => {
    expect(planAllocation([], 5, fefo)).toEqual({ lines: [], allocated: 0, shortfall: 5 });
  });
});
