import { describe, expect, it } from "vitest";

import {
  capacityLeft,
  decodeReason,
  encodeReason,
  matchRule,
  planPutaway,
  recommendPutaway,
  sizeFits,
  type BinCandidate,
  type PutawayContext,
  type PutawayInput,
  type PutawayRuleLite,
  type PutawaySku,
} from "../putaway-engine";

const sku = (over: Partial<PutawaySku> = {}): PutawaySku => ({
  id: "sku-1", categoryId: "cat-1", temperatureClass: "AMBIENT", sizeClass: "SMALL", weightKg: 1, ...over,
});

let seq = 0;
const bin = (over: Partial<BinCandidate> = {}): BinCandidate => ({
  id: `bin-${++seq}`, code: `B-${seq}`, zoneId: "zone-amb", zoneType: "STORAGE", zoneTemperature: "AMBIENT",
  sizeClass: "MEDIUM", status: "ACTIVE", isPickFace: false, allowMixedSku: true, maxUnits: null, maxWeightKg: null,
  pickSequence: seq * 10, occupancy: { units: 0, weightKg: 0, skuIds: [] }, ...over,
});

const rule = (over: Partial<PutawayRuleLite> = {}): PutawayRuleLite => ({
  name: "Ambient default", priority: 90, categoryId: null, temperatureClass: null, sizeClass: null,
  targetZoneId: "zone-amb", preferPickFace: false, ...over,
});

const input = (over: Partial<PutawayInput> = {}): PutawayInput => ({
  sku: sku(), qty: 10, status: "AVAILABLE", bins: [], rules: [rule()], defaultPickBinId: null, preferredZoneId: null, ...over,
});

describe("rule matching", () => {
  it("applies the lowest priority number first and requires every criterion to match", () => {
    const frozen = rule({ name: "Frozen", priority: 10, temperatureClass: "FROZEN", targetZoneId: "z-frz" });
    const smallAmbient = rule({ name: "Small ambient", priority: 30, temperatureClass: "AMBIENT", sizeClass: "SMALL" });
    const fallback = rule({ name: "Fallback", priority: 90 });

    expect(matchRule(sku({ temperatureClass: "FROZEN" }), [fallback, smallAmbient, frozen])?.name).toBe("Frozen");
    expect(matchRule(sku(), [fallback, smallAmbient, frozen])?.name).toBe("Small ambient");
    expect(matchRule(sku({ sizeClass: "PALLET" }), [fallback, smallAmbient, frozen])?.name).toBe("Fallback");
    expect(matchRule(sku(), [frozen])).toBeNull();
  });

  it("matches on category", () => {
    const pharma = rule({ name: "Pharma", priority: 5, categoryId: "cat-pharma", targetZoneId: "z-pharma" });
    expect(matchRule(sku({ categoryId: "cat-pharma" }), [pharma, rule()])?.name).toBe("Pharma");
    expect(matchRule(sku({ categoryId: "cat-other" }), [pharma, rule()])?.name).toBe("Ambient default");
  });
});

describe("size fit", () => {
  it("accepts equal or larger bins only", () => {
    expect(sizeFits("MEDIUM", "SMALL")).toBe(true);
    expect(sizeFits("SMALL", "SMALL")).toBe(true);
    expect(sizeFits("SMALL", "MEDIUM")).toBe(false);
    expect(sizeFits("LARGE", "PALLET")).toBe(false);
  });
});

describe("AVAILABLE stock", () => {
  it("sends a SKU to its own pick face", () => {
    const pickFace = bin({ isPickFace: true, sizeClass: "SMALL" });
    const other = bin({ sizeClass: "SMALL" });
    const rec = recommendPutaway(input({ bins: [other, pickFace], defaultPickBinId: pickFace.id }));
    expect(rec.binId).toBe(pickFace.id);
    expect(rec.reason).toBe("pick_face");
    expect(rec.alternatives.map((a) => a.binId)).toEqual([other.id]);
  });

  it("consolidates with existing stock of the same SKU", () => {
    const empty = bin({ pickSequence: 10 });
    const holdsSku = bin({ pickSequence: 20, occupancy: { units: 40, weightKg: 40, skuIds: ["sku-1"] } });
    const rec = recommendPutaway(input({ bins: [empty, holdsSku] }));
    expect(rec.binId).toBe(holdsSku.id);
    expect(rec.reason).toBe("consolidate");
  });

  it("prefers the tightest size fit", () => {
    const large = bin({ sizeClass: "LARGE", pickSequence: 10 });
    const small = bin({ sizeClass: "SMALL", pickSequence: 20 });
    expect(recommendPutaway(input({ bins: [large, small] })).binId).toBe(small.id);
  });

  it("breaks ties by pick sequence, then code", () => {
    const later = bin({ pickSequence: 50, code: "A" });
    const sooner = bin({ pickSequence: 10, code: "Z" });
    expect(recommendPutaway(input({ bins: [later, sooner] })).binId).toBe(sooner.id);
  });

  it("never uses a bin that is too small, blocked, in maintenance, or not a storage zone", () => {
    const rec = recommendPutaway(
      input({
        sku: sku({ sizeClass: "LARGE" }),
        bins: [
          bin({ sizeClass: "SMALL" }),
          bin({ status: "BLOCKED", sizeClass: "LARGE" }),
          bin({ status: "MAINTENANCE", sizeClass: "LARGE" }),
          bin({ zoneType: "RECEIVING", sizeClass: "LARGE" }),
        ],
      }),
    );
    expect(rec.binId).toBeNull();
    expect(rec.reason).toBe("no_location");
  });

  it("respects unit and weight capacity", () => {
    const fullByUnits = bin({ maxUnits: 100, occupancy: { units: 95, weightKg: 0, skuIds: [] } });
    const fullByWeight = bin({ maxWeightKg: 50, occupancy: { units: 0, weightKg: 45, skuIds: [] } });
    const roomy = bin({ maxUnits: 100, maxWeightKg: 500 });
    const rec = recommendPutaway(input({ qty: 10, sku: sku({ weightKg: 2 }), bins: [fullByUnits, fullByWeight, roomy] }));
    expect(rec.binId).toBe(roomy.id);
  });

  it("does not mix SKUs in a bin that forbids it", () => {
    const strict = bin({ allowMixedSku: false, occupancy: { units: 5, weightKg: 5, skuIds: ["other"] } });
    const ok = bin({ pickSequence: 999 });
    expect(recommendPutaway(input({ bins: [strict, ok] })).binId).toBe(ok.id);

    const strictOwn = bin({ allowMixedSku: false, occupancy: { units: 5, weightKg: 5, skuIds: ["sku-1"] }, pickSequence: 999 });
    expect(recommendPutaway(input({ bins: [strictOwn] })).binId).toBe(strictOwn.id);
  });

  it("avoids another SKU's pick face when other bins exist", () => {
    const foreignPickFace = bin({ isPickFace: true, pickSequence: 1 });
    const plain = bin({ pickSequence: 2 });
    expect(recommendPutaway(input({ bins: [foreignPickFace, plain] })).binId).toBe(plain.id);
  });

  it("follows the rule's zone, and records which rule decided", () => {
    const frozen = rule({ name: "Frozen", priority: 10, temperatureClass: "FROZEN", targetZoneId: "zone-frz" });
    const frozenBin = bin({ zoneId: "zone-frz", zoneTemperature: "FROZEN" });
    const ambientBin = bin({ zoneId: "zone-amb", zoneTemperature: "AMBIENT" });
    const rec = recommendPutaway(
      input({ sku: sku({ temperatureClass: "FROZEN" }), bins: [ambientBin, frozenBin], rules: [frozen, rule()] }),
    );
    expect(rec.binId).toBe(frozenBin.id);
    expect(rec.ruleName).toBe("Frozen");
  });

  it("falls back to another zone of the same temperature, never to the wrong temperature", () => {
    const wrongTemp = bin({ zoneId: "zone-frz", zoneTemperature: "FROZEN" });
    const sameTempOtherZone = bin({ zoneId: "zone-amb-2", zoneTemperature: "AMBIENT" });
    const target = rule({ targetZoneId: "zone-full" }); // rule zone has no usable bin

    const rec = recommendPutaway(input({ bins: [wrongTemp, sameTempOtherZone], rules: [target] }));
    expect(rec.binId).toBe(sameTempOtherZone.id);
    expect(rec.reason).toBe("fallback_zone");
    expect(rec.ruleName).toBeNull();

    expect(recommendPutaway(input({ bins: [wrongTemp], rules: [target] })).binId).toBeNull();
  });

  it("uses the SKU's preferred zone when no rule matches", () => {
    const preferred = bin({ zoneId: "zone-pref" });
    const other = bin({ pickSequence: 1 });
    const rec = recommendPutaway(input({ bins: [other, preferred], rules: [], preferredZoneId: "zone-pref" }));
    expect(rec.binId).toBe(preferred.id);
  });

  it("returns no_location when there are no bins at all", () => {
    expect(recommendPutaway(input())).toMatchObject({ binId: null, reason: "no_location", alternatives: [] });
  });
});

describe("DAMAGED and QUARANTINE stock", () => {
  const damagedZone = (over: Partial<BinCandidate> = {}) => bin({ zoneType: "DAMAGED", zoneId: "zone-dmg", ...over });
  const quarantineZone = (over: Partial<BinCandidate> = {}) => bin({ zoneType: "QUARANTINE", zoneId: "zone-qrn", ...over });

  it("routes damaged goods to the emptiest damaged-zone bin", () => {
    const busy = damagedZone({ occupancy: { units: 30, weightKg: 0, skuIds: [] } });
    const quiet = damagedZone({ occupancy: { units: 2, weightKg: 0, skuIds: [] } });
    const rec = recommendPutaway(input({ status: "DAMAGED", bins: [busy, quiet, bin()] }));
    expect(rec.binId).toBe(quiet.id);
    expect(rec.reason).toBe("damaged_zone");
  });

  it("routes quarantined goods to a quarantine bin and skips blocked ones", () => {
    const blocked = quarantineZone({ status: "BLOCKED" });
    const good = quarantineZone();
    const rec = recommendPutaway(input({ status: "QUARANTINE", bins: [blocked, good, damagedZone()] }));
    expect(rec.binId).toBe(good.id);
    expect(rec.reason).toBe("quarantine_zone");
  });

  it("reports no_location when the holding zone does not exist", () => {
    expect(recommendPutaway(input({ status: "DAMAGED", bins: [bin()] })).reason).toBe("no_location");
  });
});

describe("capacity and splitting", () => {
  it("computes the room left from the tighter of the unit and weight limits", () => {
    const heavy = sku({ weightKg: 25 });
    expect(capacityLeft(bin({ maxWeightKg: 1000 }), heavy)).toBe(40);
    expect(capacityLeft(bin({ maxWeightKg: 1000, occupancy: { units: 10, weightKg: 250, skuIds: ["x"] } }), heavy)).toBe(30);
    expect(capacityLeft(bin({ maxUnits: 12, maxWeightKg: 1000 }), heavy)).toBe(12);
    expect(capacityLeft(bin(), heavy)).toBe(Number.POSITIVE_INFINITY);
    expect(capacityLeft(bin({ maxUnits: 5, occupancy: { units: 9, weightKg: 0, skuIds: [] } }), heavy)).toBe(0); // never negative
    expect(capacityLeft(bin({ maxWeightKg: 10 }), sku({ weightKg: null }))).toBe(Number.POSITIVE_INFINITY); // unknown weight can't be limited
  });

  it("without partial placement, a quantity too big for every bin has no location", () => {
    const pallet = bin({ sizeClass: "PALLET", maxWeightKg: 1000 });
    const rec = recommendPutaway(input({ sku: sku({ weightKg: 25, sizeClass: "PALLET" }), qty: 60, bins: [pallet] }));
    expect(rec.binId).toBeNull();
  });

  it("with partial placement, reports how many units the bin takes", () => {
    const pallet = bin({ sizeClass: "PALLET", maxWeightKg: 1000 });
    const rec = recommendPutaway(input({ sku: sku({ weightKg: 25, sizeClass: "PALLET" }), qty: 60, bins: [pallet], allowPartial: true }));
    expect(rec).toMatchObject({ binId: pallet.id, qty: 40 });
  });

  const contextOf = (bins: BinCandidate[], skuOver: Partial<PutawaySku> = {}): PutawayContext => ({
    bins,
    rules: [rule()],
    skus: new Map([["sku-1", sku(skuOver)]]),
    settings: new Map(),
  });

  it("splits 60 × 25 kg sacks over two 1 000 kg pallet bins: 40 + 20", () => {
    const a = bin({ sizeClass: "PALLET", maxWeightKg: 1000, pickSequence: 10 });
    const b = bin({ sizeClass: "PALLET", maxWeightKg: 1000, pickSequence: 20 });
    const plan = planPutaway(contextOf([a, b], { weightKg: 25, sizeClass: "PALLET" }), "sku-1", 60, "AVAILABLE");
    expect(plan.map((p) => [p.recommendation.binId, p.qty])).toEqual([[a.id, 40], [b.id, 20]]);
  });

  it("reserves space as it plans, so a later placement never double-books a bin", () => {
    const only = bin({ sizeClass: "PALLET", maxWeightKg: 1000 });
    const context = contextOf([only], { weightKg: 25, sizeClass: "PALLET" });
    planPutaway(context, "sku-1", 40, "AVAILABLE");
    expect(only.occupancy.units).toBe(40);
    const second = planPutaway(context, "sku-1", 10, "AVAILABLE");
    expect(second).toHaveLength(1);
    expect(second[0]!.recommendation.binId).toBeNull(); // the only bin is now full
    expect(second[0]!.qty).toBe(10);
  });

  it("returns the unplaceable remainder as a final placement with no bin", () => {
    const a = bin({ sizeClass: "PALLET", maxWeightKg: 1000 });
    const plan = planPutaway(contextOf([a], { weightKg: 25, sizeClass: "PALLET" }), "sku-1", 100, "AVAILABLE");
    expect(plan.map((p) => [p.recommendation.binId, p.qty])).toEqual([[a.id, 40], [null, 60]]);
  });

  it("places in one go when everything fits, and handles unknown SKUs", () => {
    const roomy = bin({ maxWeightKg: 5000 });
    expect(planPutaway(contextOf([roomy]), "sku-1", 10, "AVAILABLE")).toHaveLength(1);
    expect(planPutaway(contextOf([roomy]), "missing", 10, "AVAILABLE")[0]!.recommendation.binId).toBeNull();
  });

  it("never splits whole units into fractions when a weight limit does not divide evenly", () => {
    // 55.8 kg of room holds 2.232 sacks of 25 kg — but only 2 whole ones.
    const a = bin({ sizeClass: "PALLET", maxWeightKg: 55.8, pickSequence: 10 });
    const b = bin({ sizeClass: "PALLET", maxWeightKg: 1000, pickSequence: 20 });
    const plan = planPutaway(contextOf([a, b], { weightKg: 25, sizeClass: "PALLET" }), "sku-1", 5, "AVAILABLE");
    expect(plan.every((p) => Number.isInteger(p.qty))).toBe(true);
    expect(plan.reduce((sum, p) => sum + p.qty, 0)).toBe(5);
  });

  it("does not offer a bin with less than one whole unit of room for a whole-unit request", () => {
    const tiny = bin({ sizeClass: "PALLET", maxWeightKg: 20 }); // room for 0.8 of a 25 kg sack
    const plan = planPutaway(contextOf([tiny], { weightKg: 25, sizeClass: "PALLET" }), "sku-1", 3, "AVAILABLE");
    expect(plan).toHaveLength(1);
    expect(plan[0]!.recommendation.binId).toBeNull();
    expect(plan[0]!.qty).toBe(3);
  });

  it("never suggests a zone of the wrong temperature, even when a rule points at it", () => {
    const ambient = bin({ zoneId: "z-ambient", zoneTemperature: "AMBIENT", maxUnits: 100 });
    const chilled = bin({ zoneId: "z-chilled", zoneTemperature: "CHILLED", maxUnits: 100, pickSequence: 99 });
    const context = contextOf([ambient, chilled], { temperatureClass: "CHILLED" });
    context.rules = [rule({ targetZoneId: "z-ambient" })]; // a mis-configured rule
    const [placement] = planPutaway(context, "sku-1", 5, "AVAILABLE");
    expect(placement!.recommendation.binId).toBe(chilled.id);
  });

  it("keeps the remainder as an unplaced task when the placement cap is reached", () => {
    // 150 bins that each hold exactly one unit, and 150 units to store: only 100 placements are allowed.
    const bins = Array.from({ length: 150 }, (_, i) => bin({ maxUnits: 1, pickSequence: i, code: `B-${String(i).padStart(3, "0")}` }));
    const plan = planPutaway(contextOf(bins), "sku-1", 150, "AVAILABLE");
    expect(plan.reduce((sum, p) => sum + p.qty, 0)).toBe(150);
    const last = plan[plan.length - 1]!;
    expect(last.recommendation.binId).toBeNull();
    expect(last.qty).toBe(50);
  });

  it("splits damaged goods the same way", () => {
    const dmg = (over: Partial<BinCandidate> = {}) => bin({ zoneType: "DAMAGED", zoneId: "z-d", maxUnits: 6, ...over });
    const a = dmg();
    const b = dmg();
    const plan = planPutaway(contextOf([a, b], { weightKg: 1 }), "sku-1", 10, "DAMAGED");
    expect(plan.map((p) => p.qty)).toEqual([6, 4]);
    expect(plan.every((p) => p.recommendation.reason === "damaged_zone")).toBe(true);
  });
});

describe("reason encoding", () => {
  it("round-trips a code with and without a rule name", () => {
    expect(encodeReason({ reason: "pick_face", ruleName: null })).toBe("pick_face");
    expect(encodeReason({ reason: "best_fit", ruleName: "Frozen | goods" })).toBe("best_fit|Frozen | goods");
    expect(decodeReason("best_fit|Frozen | goods")).toEqual({ code: "best_fit", ruleName: "Frozen | goods" });
    expect(decodeReason("consolidate")).toEqual({ code: "consolidate", ruleName: null });
    expect(decodeReason(null)).toBeNull();
  });
});
