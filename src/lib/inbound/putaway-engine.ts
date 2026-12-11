/**
 * Putaway recommendation engine — pure and deterministic (no I/O), so every rule
 * is unit-tested. The database loader lives in putaway.ts.
 *
 * Given a SKU, a quantity and the stock status it will have once stored, it
 * returns the best bin and WHY, using category / size / temperature as the
 * product brief requires:
 *
 *   DAMAGED     → a bin in a DAMAGED zone
 *   QUARANTINE  → a bin in a QUARANTINE zone
 *   AVAILABLE   → 1. zone from the first matching PutawayRule (priority order),
 *                    else any STORAGE zone of the SKU's temperature class
 *                 2. keep bins that are active, big enough, with spare capacity,
 *                    and that do not break a "no mixed SKU" rule
 *                 3. score: own pick face > consolidate with existing stock >
 *                    tightest size fit > earlier on the pick route
 */

export type Size = "SMALL" | "MEDIUM" | "LARGE" | "PALLET";
export type Temperature = "AMBIENT" | "CHILLED" | "FROZEN";
export type StoredStatus = "AVAILABLE" | "QUARANTINE" | "DAMAGED";

/** Stored in PutawayTask.suggestionReason (translated in the UI). */
export type PutawayReason =
  | "pick_face"
  | "consolidate"
  | "best_fit"
  | "fallback_zone"
  | "damaged_zone"
  | "quarantine_zone"
  | "no_location";

export interface PutawaySku {
  id: string;
  categoryId: string | null;
  temperatureClass: Temperature;
  sizeClass: Size;
  weightKg: number | null;
}

export interface BinCandidate {
  id: string;
  code: string;
  zoneId: string;
  zoneType: "RECEIVING" | "STORAGE" | "PICKING" | "STAGING" | "SHIPPING" | "QUARANTINE" | "RETURNS" | "DAMAGED";
  zoneTemperature: Temperature;
  sizeClass: Size;
  status: "ACTIVE" | "BLOCKED" | "MAINTENANCE";
  isPickFace: boolean;
  allowMixedSku: boolean;
  maxUnits: number | null;
  maxWeightKg: number | null;
  pickSequence: number;
  occupancy: { units: number; weightKg: number; skuIds: readonly string[] };
}

export interface PutawayRuleLite {
  name: string;
  priority: number;
  categoryId: string | null;
  temperatureClass: Temperature | null;
  sizeClass: Size | null;
  targetZoneId: string;
  preferPickFace: boolean;
}

export interface PutawayInput {
  sku: PutawaySku;
  qty: number;
  status: StoredStatus;
  bins: readonly BinCandidate[];
  rules: readonly PutawayRuleLite[];
  /** SKU's configured pick-face bin in this warehouse. */
  defaultPickBinId: string | null;
  preferredZoneId: string | null;
  /**
   * When true a bin only needs room for SOME of the quantity and the result says how many units
   * it takes (see `planPutaway`). When false the whole quantity must fit in one bin.
   */
  allowPartial?: boolean;
}

export interface Recommendation {
  binId: string | null;
  reason: PutawayReason;
  /** Name of the rule that chose the zone, when one did. */
  ruleName: string | null;
  score: number;
  /** Units this recommendation places in `binId` (all of the request unless partial). */
  qty: number;
  /** Next-best bins, so a supervisor can see the alternatives. */
  alternatives: { binId: string; score: number }[];
}

/** Everything the engine needs for one warehouse; built from the database by putaway.ts. */
export interface PutawayContext {
  bins: BinCandidate[];
  rules: PutawayRuleLite[];
  skus: Map<string, PutawaySku>;
  settings: Map<string, { defaultPickBinId: string | null; preferredZoneId: string | null }>;
}

export interface PlannedPlacement {
  qty: number;
  recommendation: Recommendation;
}

export const SIZE_RANK: Record<Size, number> = { SMALL: 0, MEDIUM: 1, LARGE: 2, PALLET: 3 };

/** A bin fits when it is at least as large as the SKU needs. */
export const sizeFits = (bin: Size, sku: Size): boolean => SIZE_RANK[bin] >= SIZE_RANK[sku];

const SCORE = { ownPickFace: 100, consolidate: 60, tightFit: 20, nearFit: 10, foreignPickFace: -40, emptyBonus: 5 } as const;

const round3 = (n: number) => Math.floor(n * 1000 + 1e-9) / 1000;

/**
 * How many more units of this SKU the bin can take, by unit limit and by weight
 * limit, whichever bites first. Infinity when the bin is unconstrained.
 */
export function capacityLeft(bin: BinCandidate, sku: PutawaySku): number {
  let left = Number.POSITIVE_INFINITY;
  if (bin.maxUnits !== null) left = Math.min(left, bin.maxUnits - bin.occupancy.units);
  if (bin.maxWeightKg !== null && sku.weightKg !== null && sku.weightKg > 0) {
    left = Math.min(left, (bin.maxWeightKg - bin.occupancy.weightKg) / sku.weightKg);
  }
  return Math.max(0, round3(left));
}

const hasCapacity = (bin: BinCandidate, sku: PutawaySku, qty: number): boolean => capacityLeft(bin, sku) >= qty;

function allowsSku(bin: BinCandidate, skuId: string): boolean {
  return bin.allowMixedSku || bin.occupancy.skuIds.length === 0 || bin.occupancy.skuIds.includes(skuId);
}

const isUsable = (bin: BinCandidate) => bin.status === "ACTIVE";

/** First rule (by priority) whose every non-null criterion matches the SKU. */
export function matchRule(sku: PutawaySku, rules: readonly PutawayRuleLite[]): PutawayRuleLite | null {
  return (
    [...rules]
      .sort((a, b) => a.priority - b.priority)
      .find(
        (r) =>
          (r.categoryId === null || r.categoryId === sku.categoryId) &&
          (r.temperatureClass === null || r.temperatureClass === sku.temperatureClass) &&
          (r.sizeClass === null || r.sizeClass === sku.sizeClass),
      ) ?? null
  );
}

const none = (reason: PutawayReason): Recommendation => ({ binId: null, reason, ruleName: null, score: 0, qty: 0, alternatives: [] });

/**
 * The most a bin should be asked to take of this request. A request for whole units is only ever
 * split into whole units: a weight limit of 55.8 kg holds 2 sacks of 25 kg, not 2.232 of them.
 */
const placed = (bin: BinCandidate, input: PutawayInput): number => {
  if (!input.allowPartial) return input.qty;
  const room = capacityLeft(bin, input.sku);
  return Math.min(input.qty, Number.isInteger(input.qty) ? Math.floor(room) : room);
};

/** What a bin must be able to hold to be a candidate at all. */
const needed = (input: PutawayInput): number => (input.allowPartial ? Math.min(input.qty, 1) : input.qty);

/** Bins for damaged / quarantined stock: the emptiest active bin of that zone type. */
function pickHoldingBin(input: PutawayInput, zoneType: "DAMAGED" | "QUARANTINE", reason: PutawayReason): Recommendation {
  const bins = input.bins
    .filter((b) => b.zoneType === zoneType && isUsable(b) && hasCapacity(b, input.sku, needed(input)))
    .sort((a, b) => a.occupancy.units - b.occupancy.units || a.code.localeCompare(b.code));
  const [best, ...rest] = bins;
  if (!best) return none("no_location");
  return {
    binId: best.id,
    reason,
    ruleName: null,
    score: 0,
    qty: placed(best, input),
    alternatives: rest.slice(0, 3).map((b) => ({ binId: b.id, score: 0 })),
  };
}

function scoreBin(bin: BinCandidate, input: PutawayInput, rule: PutawayRuleLite | null): { score: number; reason: PutawayReason } {
  let score = 0;
  let reason: PutawayReason = "best_fit";

  const holdsSku = bin.occupancy.skuIds.includes(input.sku.id);
  if (bin.id === input.defaultPickBinId) {
    score += SCORE.ownPickFace + (rule?.preferPickFace ? 20 : 0);
    reason = "pick_face";
  } else if (bin.isPickFace) {
    // Someone else's pick face: avoid cluttering it unless nothing better exists.
    score += SCORE.foreignPickFace;
  }

  if (holdsSku) {
    score += SCORE.consolidate;
    if (reason !== "pick_face") reason = "consolidate";
  } else if (bin.occupancy.units === 0) {
    score += SCORE.emptyBonus;
  }

  const slack = SIZE_RANK[bin.sizeClass] - SIZE_RANK[input.sku.sizeClass];
  score += slack === 0 ? SCORE.tightFit : slack === 1 ? SCORE.nearFit : 0;

  return { score, reason };
}

export function recommendPutaway(input: PutawayInput): Recommendation {
  if (input.status === "DAMAGED") return pickHoldingBin(input, "DAMAGED", "damaged_zone");
  if (input.status === "QUARANTINE") return pickHoldingBin(input, "QUARANTINE", "quarantine_zone");

  const rule = matchRule(input.sku, input.rules);

  // The temperature class is a hard rule in BOTH passes: a rule or preferred zone that points at the wrong
  // class (chilled goods, ambient zone) must not produce a suggestion that putaway would then reject.
  const eligible = (bin: BinCandidate) =>
    bin.zoneType === "STORAGE" &&
    bin.zoneTemperature === input.sku.temperatureClass &&
    isUsable(bin) &&
    sizeFits(bin.sizeClass, input.sku.sizeClass) &&
    hasCapacity(bin, input.sku, needed(input)) &&
    allowsSku(bin, input.sku.id);

  // Pass 1: the zone the rule (or the SKU's preferred zone) points at.
  const targetZone = rule?.targetZoneId ?? input.preferredZoneId;
  let pool = targetZone ? input.bins.filter((b) => b.zoneId === targetZone && eligible(b)) : [];
  let fallback = false;

  // Pass 2: any storage zone that satisfies the same rules.
  if (pool.length === 0) {
    pool = input.bins.filter(eligible);
    fallback = targetZone !== null;
  }

  if (pool.length === 0) return none("no_location");

  const ranked = pool
    .map((bin) => ({ bin, ...scoreBin(bin, input, rule) }))
    .sort((a, b) => b.score - a.score || a.bin.pickSequence - b.bin.pickSequence || a.bin.code.localeCompare(b.bin.code));

  const [best, ...rest] = ranked;
  if (!best) return none("no_location");

  return {
    binId: best.bin.id,
    reason: fallback && best.reason === "best_fit" ? "fallback_zone" : best.reason,
    ruleName: rule && !fallback ? rule.name : null,
    score: best.score,
    qty: placed(best.bin, input),
    alternatives: rest.slice(0, 3).map((r) => ({ binId: r.bin.id, score: r.score })),
  };
}

const MAX_PLACEMENTS = 100;

/**
 * Place a whole quantity, splitting it across bins when no single bin has room
 * (60 sacks of rice at 25 kg do not fit a 1 000 kg pallet bin). Each placement
 * reserves its space in `context`, so the next one — and the next SKU in the same
 * batch — sees it. Anything that cannot be placed comes back as a final
 * placement with no bin, for a supervisor to resolve.
 */
export function planPutaway(context: PutawayContext, skuId: string, qty: number, status: StoredStatus): PlannedPlacement[] {
  const sku = context.skus.get(skuId);
  if (!sku) return [{ qty, recommendation: none("no_location") }];
  const setting = context.settings.get(skuId);

  const plan: PlannedPlacement[] = [];
  let remaining = qty;

  while (remaining > 0 && plan.length < MAX_PLACEMENTS) {
    const recommendation = recommendPutaway({
      sku,
      qty: remaining,
      status,
      bins: context.bins,
      rules: context.rules,
      defaultPickBinId: setting?.defaultPickBinId ?? null,
      preferredZoneId: setting?.preferredZoneId ?? null,
      allowPartial: true,
    });

    const bin = recommendation.binId ? context.bins.find((b) => b.id === recommendation.binId) : undefined;
    if (!bin || recommendation.qty <= 0) {
      plan.push({ qty: remaining, recommendation: none("no_location") });
      remaining = 0;
      break;
    }

    bin.occupancy = {
      units: bin.occupancy.units + recommendation.qty,
      weightKg: bin.occupancy.weightKg + recommendation.qty * (sku.weightKg ?? 0),
      skuIds: bin.occupancy.skuIds.includes(skuId) ? bin.occupancy.skuIds : [...bin.occupancy.skuIds, skuId],
    };
    plan.push({ qty: recommendation.qty, recommendation });
    remaining = round3(remaining - recommendation.qty);
  }

  // Hitting the placement cap must not make stock vanish from the plan: the remainder becomes a task
  // with no bin, which a supervisor resolves.
  if (remaining > 0) plan.push({ qty: remaining, recommendation: none("no_location") });
  return plan;
}

/** The reason is stored as "<code>" or "<code>|<rule name>". */
export const encodeReason = (rec: Pick<Recommendation, "reason" | "ruleName">): string =>
  rec.ruleName ? `${rec.reason}|${rec.ruleName}` : rec.reason;

export function decodeReason(stored: string | null | undefined): { code: string; ruleName: string | null } | null {
  if (!stored) return null;
  const [code = "", ...rule] = stored.split("|");
  return { code, ruleName: rule.length ? rule.join("|") : null };
}
