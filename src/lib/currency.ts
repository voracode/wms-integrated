/**
 * USD formatting and exact money arithmetic.
 *
 * Display is ALWAYS `en-US` / USD ("$1,234.50") whatever language the UI is in —
 * the business quotes, invoices and reconciles in one format. Only labels are
 * translated.
 *
 * Arithmetic never touches floating point: amounts are parsed from their decimal
 * string into integer cents (BigInt), so 0.1 + 0.2 is exactly 0.30.
 */

export const APP_CURRENCY = "USD";
export const APP_CURRENCY_LOCALE = "en-US";

/** Anything we can read a decimal amount from, including Prisma.Decimal. */
export type MoneyInput = number | bigint | string | { toString(): string } | null | undefined;

const standard = new Intl.NumberFormat(APP_CURRENCY_LOCALE, {
  style: "currency",
  currency: APP_CURRENCY,
});

const compact = new Intl.NumberFormat(APP_CURRENCY_LOCALE, {
  style: "currency",
  currency: APP_CURRENCY,
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Unit costs are held to 4 decimals; show them without dropping real precision. */
const precise = new Intl.NumberFormat(APP_CURRENCY_LOCALE, {
  style: "currency",
  currency: APP_CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

type NumericString = `${number}`;

/**
 * Normalise to a plain decimal string ("1234.5"), or null when it is not a number.
 * Avoids exponent notation (Decimal.toString() can emit "1e-7").
 */
function toDecimalString(input: MoneyInput): string | null {
  if (input === null || input === undefined) return null;

  if (typeof input === "number") {
    return Number.isFinite(input) ? input.toFixed(6) : null;
  }
  if (typeof input === "bigint") return input.toString();

  const maybeFixed = input as { toFixed?: (digits: number) => string };
  const text =
    typeof input !== "string" && typeof maybeFixed.toFixed === "function"
      ? maybeFixed.toFixed(6)
      : String(input);

  const trimmed = text.trim();
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? trimmed : null;
}

function formatWith(formatter: Intl.NumberFormat, value: MoneyInput, fallback: string): string {
  const text = toDecimalString(value);
  // Intl accepts exact decimal strings, so Decimal values are not rounded via float.
  return text === null ? fallback : formatter.format(text as NumericString);
}

/** "$1,234.50" — the standard money display. */
export function formatUSD(value: MoneyInput, fallback = "—"): string {
  return formatWith(standard, value, fallback);
}

/** "$1.2K" / "$3.4M" — for dashboard KPI cards. */
export function formatUSDCompact(value: MoneyInput, fallback = "—"): string {
  return formatWith(compact, value, fallback);
}

/** "$12.3456" — unit costs and average costs (up to 4 decimals). */
export function formatUnitCost(value: MoneyInput, fallback = "—"): string {
  return formatWith(precise, value, fallback);
}

// ── exact arithmetic ─────────────────────────────────────────────────────────

/**
 * Exact amount in integer cents, rounded half away from zero.
 * Throws on anything that is not a finite decimal number.
 */
export function toCents(input: MoneyInput): bigint {
  const text = toDecimalString(input);
  if (text === null) throw new RangeError(`Not a valid amount: ${String(input)}`);

  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = (negative ? text.slice(1) : text).split(".");
  const padded = `${fraction}00`;
  let cents = BigInt(whole) * 100n + BigInt(padded.slice(0, 2));
  if (padded.charCodeAt(2) >= 53 /* "5" */) cents += 1n;
  return negative ? -cents : cents;
}

/** Integer cents → "1234.50" (plain decimal string, no symbol). */
export function fromCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/** Exact sum of amounts, returned as a "1234.50" string. */
export function sumMoney(values: Iterable<MoneyInput>): string {
  let total = 0n;
  for (const value of values) total += toCents(value);
  return fromCents(total);
}

/** Round an amount to cents and return it as a "1234.50" string. */
export function roundMoney(value: MoneyInput): string {
  return fromCents(toCents(value));
}

/**
 * Parse text typed into a money field ("$1,234.5", " 12 ") into "1234.50",
 * or null if it is not a valid non-garbage amount.
 */
export function parseMoney(text: string): string | null {
  const cleaned = text.replace(/[\s$,]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return roundMoney(cleaned);
}
