import { describe, expect, it } from "vitest";

import { csvCell, csvLine, decodeAuditCursor, encodeAuditCursor, parseAuditFilters, redact, REDACTED } from "../../audit-format";
import { healthStatus } from "../../health-status";
import { addLabor, changePercent, classifyAbc, EMPTY_LABOR, laborRates, percent, percentile, ratio, validAbcThresholds } from "../kpi";
import { MAX_PERIOD_DAYS, parsePeriod, periodDayKeys, presetPeriod, previousPeriod } from "../period";

// 2026-12-06 10:00 in Dili = 01:00 UTC the same day.
const NOW = new Date("2026-12-06T01:00:00Z");

describe("reporting period", () => {
  it("defaults to the last 30 Dili days ending today and covers whole days", () => {
    const p = parsePeriod({}, NOW);
    expect([p.fromKey, p.toKey, p.days]).toEqual(["2026-11-07", "2026-12-06", 30]);
    expect(p.from.toISOString()).toBe("2026-11-06T15:00:00.000Z"); // 00:00 Dili = 15:00 UTC the day before
    expect(p.to.toISOString()).toBe("2026-12-06T15:00:00.000Z"); // exclusive: start of the next Dili day
  });

  it("uses the Dili calendar day, not the UTC one, to decide what 'today' is", () => {
    // 23:30 UTC on the 5th is already the 6th in Dili.
    expect(parsePeriod({}, new Date("2026-12-05T23:30:00Z")).toKey).toBe("2026-12-06");
  });

  it("repairs what it is given: swapped ends, future end, garbage, over-long windows", () => {
    expect(parsePeriod({ from: "2026-12-05", to: "2026-12-01" }, NOW)).toMatchObject({ fromKey: "2026-12-01", toKey: "2026-12-05", days: 5 });
    expect(parsePeriod({ from: "2026-12-01", to: "2027-06-01" }, NOW).toKey).toBe("2026-12-06");
    expect(parsePeriod({ from: "banana", to: "2026-02-31" }, NOW)).toMatchObject({ toKey: "2026-12-06", days: 30 });
    const long = parsePeriod({ from: "2020-01-01", to: "2026-12-06" }, NOW);
    expect(long.days).toBe(MAX_PERIOD_DAYS);
    expect(long.toKey).toBe("2026-12-06");
  });

  it("lists every day key, builds presets and the preceding window", () => {
    const week = presetPeriod(7, NOW);
    expect(periodDayKeys(week)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    const before = previousPeriod(week);
    expect([before.fromKey, before.toKey, before.days]).toEqual(["2026-11-23", "2026-11-29", 7]);
    expect(before.to.getTime()).toBe(week.from.getTime()); // no gap, no overlap
  });
});

describe("KPI arithmetic", () => {
  it("returns null instead of dividing by nothing", () => {
    expect(percent(1, 0)).toBeNull();
    expect(ratio(5, 0)).toBeNull();
    expect(changePercent(5, 0)).toBeNull();
    expect(percent(1, 3)).toBe(33.3);
    expect(ratio(10, 4)).toBe(2.5);
    expect(changePercent(150, 100)).toBe(50);
    expect(changePercent(50, 100)).toBe(-50);
  });

  it("interpolates percentiles", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(percentile([7], 0.9)).toBe(7);
  });

  it("computes labor rates over timed work only", () => {
    const totals = addLabor(addLabor(EMPTY_LABOR, { tasks: 3, units: 120, timedUnits: 100, seconds: 3600, timedTasks: 2, errors: 3 }), { tasks: 1, units: 30, timedUnits: 0, seconds: 0, timedTasks: 0, errors: 0 });
    expect(totals).toEqual({ tasks: 4, units: 150, timedUnits: 100, seconds: 3600, timedTasks: 2, errors: 3 });
    // Speed uses the 100 timed units over the 1 timed hour — not all 150 units.
    expect(laborRates(totals)).toEqual({ hours: 1, unitsPerHour: 100, secondsPerTask: 1800, errorsPer100Units: 2 });
    expect(laborRates(EMPTY_LABOR)).toEqual({ hours: 0, unitsPerHour: null, secondsPerTask: null, errorsPer100Units: null });
  });
});

describe("ABC classification", () => {
  const items = [
    { id: "1", code: "S1", value: 700 }, { id: "2", code: "S2", value: 150 }, { id: "3", code: "S3", value: 100 },
    { id: "4", code: "S4", value: 30 }, { id: "5", code: "S5", value: 20 }, { id: "6", code: "S6", value: 0 },
  ];

  it("cuts at the cumulative thresholds; the item that crosses a line stays in the higher class", () => {
    const rows = classifyAbc(items, { a: 80, b: 95 });
    expect(rows.map((r) => [r.code, r.abc])).toEqual([["S1", "A"], ["S2", "A"], ["S3", "B"], ["S4", "C"], ["S5", "C"], ["S6", "C"]]);
    expect(rows[0]).toMatchObject({ share: 70, cumulative: 70, rank: 1 });
    expect(rows[1]).toMatchObject({ share: 15, cumulative: 85 }); // started at 70 % < 80, so it is still A
    expect(rows.at(-1)).toMatchObject({ share: 0, abc: "C" }); // no consumption is never A or B
  });

  it("is stable for ties and copes with no consumption at all", () => {
    const tied = classifyAbc([{ id: "b", code: "B", value: 10 }, { id: "a", code: "A", value: 10 }]);
    expect(tied.map((r) => r.code)).toEqual(["A", "B"]);
    expect(classifyAbc([{ id: "x", code: "X", value: 0 }]).map((r) => r.abc)).toEqual(["C"]);
    expect(classifyAbc([])).toEqual([]);
  });

  it("validates thresholds", () => {
    expect(validAbcThresholds({ a: 80, b: 95 })).toBe(true);
    expect(validAbcThresholds({ a: 95, b: 80 })).toBe(false);
    expect(validAbcThresholds({ a: 0, b: 50 })).toBe(false);
    expect(validAbcThresholds({ a: 50, b: 101 })).toBe(false);
    expect(validAbcThresholds({ a: Number.NaN, b: 90 })).toBe(false);
  });
});

describe("audit viewer rules", () => {
  it("keeps only well-formed filters", () => {
    const f = parseAuditFilters({ action: "sku.", entityType: "Sku", entityId: "abc-123", user: " admin ", source: "API", warehouse: "not-a-uuid", from: "2026-12-01", to: "2026-12-03" }, NOW);
    expect(f).toMatchObject({ action: "sku.", entityType: "Sku", entityId: "abc-123", user: "admin", source: "API" });
    expect(f.warehouseId).toBeUndefined();
    expect(f.period).toMatchObject({ fromKey: "2026-12-01", toKey: "2026-12-03" });
    const bad = parseAuditFilters({ action: "x; DROP TABLE", entityType: "a b", source: "HACK", entityId: "x".repeat(200) }, NOW);
    expect(bad.action).toBeUndefined();
    expect(bad.entityType).toBeUndefined();
    expect(bad.source).toBeUndefined();
    expect(bad.entityId).toBeUndefined();
    expect(bad.period.days).toBe(7); // default window
  });

  it("redacts anything that looks like a credential, at any depth", () => {
    const shown = redact({ name: "x", passwordHash: "abc", nested: { apiKey: "k", ok: 1, list: [{ signingSecret: "s", fine: "yes" }] }, token: "t", authorization: "Bearer z" }) as Record<string, unknown>;
    expect(shown).toEqual({ name: "x", passwordHash: REDACTED, nested: { apiKey: REDACTED, ok: 1, list: [{ signingSecret: REDACTED, fine: "yes" }] }, token: REDACTED, authorization: REDACTED });
    expect(redact(null)).toBeNull();
    expect(redact("plain")).toBe("plain");
    // Flags and ids that merely contain a secret-looking word stay readable; look-alike words are not hidden either.
    expect(redact({ mustChangePassword: true, apiKeyId: "k-1", passwordChangedAt: "2026-01-01", passed: 3, bypass: "no", otp: "123456", jwtToken: "x", encryptionKey: "y" })).toEqual({
      mustChangePassword: true, apiKeyId: "k-1", passwordChangedAt: "2026-01-01", passed: 3, bypass: "no", otp: REDACTED, jwtToken: REDACTED, encryptionKey: REDACTED,
    });
    // A webhook URL may carry credentials in its userinfo or query string.
    expect(redact({ url: "https://user:pw@hooks.example.com/in?token=abc#x", plain: "https://hooks.example.com/in", text: "see https://x.y/?q=1" })).toEqual({
      url: "https://hooks.example.com/in?…", plain: "https://hooks.example.com/in", text: "see https://x.y/?q=1",
    });
  });

  it("writes safe CSV: quotes, and neutralises spreadsheet formulas", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(null)).toBe("");
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvLine(["a", 1, new Date("2026-01-01T00:00:00Z")])).toBe("a,1,2026-01-01T00:00:00.000Z");
  });

  it("round-trips the paging cursor and refuses a forged one", () => {
    const at = new Date("2026-12-06T01:00:00.123Z");
    const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    expect(decodeAuditCursor(encodeAuditCursor(at, id))).toEqual({ occurredAt: at, id });
    expect(decodeAuditCursor("garbage")).toBeNull();
    expect(decodeAuditCursor(Buffer.from(`${at.toISOString()}|1; DROP`).toString("base64url"))).toBeNull();
    expect(decodeAuditCursor(undefined)).toBeNull();
  });
});

describe("health status", () => {
  it("is down without the database, degraded without Redis or the worker, ok otherwise", () => {
    expect(healthStatus({ database: false, redis: true, worker: true })).toBe("down");
    expect(healthStatus({ database: true, redis: false, worker: true })).toBe("degraded");
    expect(healthStatus({ database: true, redis: true, worker: false })).toBe("degraded");
    expect(healthStatus({ database: true, redis: true, worker: true })).toBe("ok");
  });
});
