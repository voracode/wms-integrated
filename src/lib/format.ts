import { resolveIntlLocale } from "@/i18n/config";

/**
 * Locale-aware number formatting for quantities and percentages.
 * Money is deliberately NOT here — see currency.ts (always en-US / USD).
 */

type NumericString = `${number}`;
export type NumericInput = number | bigint | string | { toString(): string } | null | undefined;

function normalise(value: NumericInput): number | bigint | NumericString | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value;

  const text = String(value).trim();
  return /^-?\d+(\.\d+)?$/.test(text) ? (text as NumericString) : null;
}

export function formatNumber(
  value: NumericInput,
  locale: string = "en",
  options?: Intl.NumberFormatOptions,
  fallback = "—",
): string {
  const normalised = normalise(value);
  if (normalised === null) return fallback;
  return new Intl.NumberFormat(resolveIntlLocale(locale), options).format(normalised);
}

/** Stock quantities: whole numbers stay whole, fractions show up to 3 digits. */
export function formatQuantity(value: NumericInput, locale: string = "en", maxFractionDigits = 3): string {
  return formatNumber(value, locale, { maximumFractionDigits: maxFractionDigits });
}

/** 0.256 → "25.6%". Pass a fraction, not a percentage. */
export function formatPercent(fraction: NumericInput, locale: string = "en", fractionDigits = 1): string {
  const normalised = normalise(fraction);
  if (normalised === null) return "—";
  return new Intl.NumberFormat(resolveIntlLocale(locale), {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(Number(normalised));
}
