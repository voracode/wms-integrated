import { formatNumber } from "@/lib/format";

/** 87.5 → "87.5%"; null stays null so the tile can say why there is no figure. */
export function pct(value: number | null, locale: string, digits = 1): string | null {
  if (value === null) return null;
  return `${formatNumber(value, locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

/** +12.5 → "+12.5%", -3 → "-3.0%". */
export function signedPct(value: number, locale: string): string {
  return `${formatNumber(value, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" })}%`;
}

/** A plain figure with at most `digits` decimals; null stays null. */
export function figure(value: number | null, locale: string, digits = 1): string | null {
  if (value === null) return null;
  return formatNumber(value, locale, { maximumFractionDigits: digits });
}
