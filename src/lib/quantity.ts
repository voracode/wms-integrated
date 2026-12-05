/**
 * Stock quantities are stored as DECIMAL(14,3). Anything the database cannot represent exactly (0.0001, NaN,
 * Infinity, 1e12) must be refused at the service boundary with a readable error, not left to trip a CHECK
 * constraint deep inside a transaction.
 */

/** Largest quantity a single document line may carry (well inside DECIMAL(14,3)). */
export const MAX_QUANTITY = 1_000_000_000;

const hasAtMostThreeDecimals = (value: number): boolean => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6;

/** A finite quantity of at most 3 decimals, above zero (or zero too, with `allowZero`) and not absurdly large. */
export function isValidQuantity(value: unknown, allowZero = false): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (allowZero ? value >= 0 : value > 0) &&
    value <= MAX_QUANTITY &&
    hasAtMostThreeDecimals(value)
  );
}
