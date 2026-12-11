import { describe, expect, it } from "vitest";

import {
  formatUnitCost,
  formatUSD,
  formatUSDCompact,
  fromCents,
  parseMoney,
  roundMoney,
  sumMoney,
  toCents,
} from "../currency";
import { formatNumber, formatPercent, formatQuantity } from "../format";

/** Mimics Prisma.Decimal: toString may use exponent notation, toFixed never does. */
const decimalLike = (text: string, exp?: string) => ({
  toString: () => exp ?? text,
  toFixed: (digits: number) => Number(text).toFixed(digits),
});

describe("formatUSD", () => {
  it("always uses en-US currency format", () => {
    expect(formatUSD(1234.5)).toBe("$1,234.50");
    expect(formatUSD("1234567.891")).toBe("$1,234,567.89");
    expect(formatUSD(0)).toBe("$0.00");
    expect(formatUSD(-5)).toBe("-$5.00");
  });

  it("accepts bigint, decimal strings and Decimal-like objects", () => {
    expect(formatUSD(12n)).toBe("$12.00");
    expect(formatUSD("19.999")).toBe("$20.00");
    expect(formatUSD(decimalLike("0.0000001", "1e-7"))).toBe("$0.00");
  });

  it("uses the fallback for missing or invalid values", () => {
    expect(formatUSD(null)).toBe("—");
    expect(formatUSD(undefined)).toBe("—");
    expect(formatUSD("abc")).toBe("—");
    expect(formatUSD(Number.NaN, "n/a")).toBe("n/a");
  });

  it("formats compact KPI values and 4-decimal unit costs", () => {
    expect(formatUSDCompact(1_234_567)).toBe("$1.2M");
    expect(formatUSDCompact(950)).toBe("$950");
    expect(formatUnitCost("12.3456")).toBe("$12.3456");
    expect(formatUnitCost("12.5")).toBe("$12.50");
  });
});

describe("exact money arithmetic", () => {
  it("has no floating-point drift", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(sumMoney([0.1, 0.2])).toBe("0.30");
    expect(sumMoney(["19.99", "0.01"])).toBe("20.00");
    expect(sumMoney(Array.from({ length: 10 }, () => "0.10"))).toBe("1.00");
  });

  it("rounds half away from zero to cents", () => {
    expect(toCents("2.675")).toBe(268n);
    expect(toCents("2.674")).toBe(267n);
    expect(toCents("-2.675")).toBe(-268n);
    expect(roundMoney("10.005")).toBe("10.01");
    expect(roundMoney(7)).toBe("7.00");
  });

  it("handles sign and padding when converting back", () => {
    expect(fromCents(5n)).toBe("0.05");
    expect(fromCents(-5n)).toBe("-0.05");
    expect(fromCents(123450n)).toBe("1234.50");
  });

  it("throws on values that are not amounts", () => {
    expect(() => toCents("12abc")).toThrow(RangeError);
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
    expect(() => toCents(null)).toThrow(RangeError);
  });

  it("parses what a user types into a money field", () => {
    expect(parseMoney("$1,234.5")).toBe("1234.50");
    expect(parseMoney(" 12 ")).toBe("12.00");
    expect(parseMoney("-3.456")).toBe("-3.46");
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.2.3")).toBeNull();
    expect(parseMoney("")).toBeNull();
  });
});

describe("quantity and percent formatting (locale aware)", () => {
  it("keeps whole numbers whole and trims fractions", () => {
    expect(formatQuantity(1500, "en")).toBe("1,500");
    expect(formatQuantity("2.5", "en")).toBe("2.5");
    expect(formatQuantity("2.123456", "en")).toBe("2.123");
  });

  it("follows locale grouping", () => {
    expect(formatNumber(1234567.5, "id")).toBe("1.234.567,5");
  });

  it("formats fractions as percentages", () => {
    expect(formatPercent(0.256, "en")).toBe("25.6%");
    expect(formatPercent(null)).toBe("—");
  });
});
