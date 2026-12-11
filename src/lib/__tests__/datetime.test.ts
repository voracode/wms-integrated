import { describe, expect, it } from "vitest";

import {
  addDiliDays,
  addHours,
  computeSlaDeadline,
  daysUntil,
  diliDayRange,
  diliLocalToUtc,
  endOfDiliDay,
  formatDate,
  formatDateOnly,
  formatDateOnlyDisplay,
  formatDateTime,
  formatDiliStamp,
  formatDuration,
  formatTime,
  getDiliOffsetMs,
  getDiliParts,
  getSlaStatus,
  isExpired,
  parseDateOnly,
  parseDiliLocal,
  startOfDiliDay,
  toDate,
  toDiliDateKey,
  toDiliIsoString,
  todayInDili,
} from "../datetime";

const HOUR = 3_600_000;

describe("host independence", () => {
  it("runs under a non-Dili TZ (vitest.config sets America/Los_Angeles)", () => {
    expect(process.env.TZ).toBe("America/Los_Angeles");
    expect(new Date("2026-12-05T05:00:00Z").getTimezoneOffset()).not.toBe(-540);
  });
});

describe("Dili zone arithmetic", () => {
  it("is UTC+9 all year", () => {
    expect(getDiliOffsetMs(new Date("2026-01-15T00:00:00Z"))).toBe(9 * HOUR);
    expect(getDiliOffsetMs(new Date("2026-07-15T00:00:00Z"))).toBe(9 * HOUR);
  });

  it("reads wall-clock parts in Dili", () => {
    expect(getDiliParts("2026-12-05T05:03:09Z")).toEqual({
      year: 2026, month: 12, day: 5, hour: 14, minute: 3, second: 9,
    });
  });

  it("converts Dili wall time to the UTC instant", () => {
    expect(diliLocalToUtc({ year: 2026, month: 12, day: 5 }).toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(diliLocalToUtc({ year: 2026, month: 12, day: 5, hour: 14, minute: 30 }).toISOString()).toBe(
      "2026-12-05T05:30:00.000Z",
    );
  });

  it("parses user input as Dili time", () => {
    expect(parseDiliLocal("2026-12-05").toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(parseDiliLocal("2026-12-05T14:30").toISOString()).toBe("2026-12-05T05:30:00.000Z");
    expect(parseDiliLocal("2026-12-05 14:30:15").toISOString()).toBe("2026-12-05T05:30:15.000Z");
  });

  it("rejects malformed and impossible dates", () => {
    expect(() => parseDiliLocal("05/12/2026")).toThrow(RangeError);
    expect(() => parseDiliLocal("2026-02-31")).toThrow(/real calendar/);
    expect(() => parseDiliLocal("2026-13-01")).toThrow(RangeError);
    expect(() => parseDiliLocal("2026-12-05T25:00")).toThrow(RangeError);
  });

  it("finds the Dili calendar day across the UTC boundary", () => {
    // 16:00Z on the 4th is already 01:00 on the 5th in Dili.
    expect(toDiliDateKey("2026-12-04T16:00:00Z")).toBe("2026-12-05");
    expect(toDiliDateKey("2026-12-31T15:00:00Z")).toBe("2027-01-01");
    expect(toDiliDateKey("2026-12-31T14:59:59Z")).toBe("2026-12-31");
  });

  it("computes day boundaries", () => {
    expect(startOfDiliDay("2026-12-04T16:00:00Z").toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(endOfDiliDay("2026-12-04T16:00:00Z").toISOString()).toBe("2026-12-05T14:59:59.999Z");
  });

  it("gives a half-open UTC range for a Dili day", () => {
    const { from, to } = diliDayRange("2026-12-05");
    expect(from.toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-05T15:00:00.000Z");
  });

  it("adds calendar days across month and year ends", () => {
    expect(toDiliDateKey(addDiliDays("2026-12-30T05:00:00Z", 3))).toBe("2027-01-02");
    expect(toDiliDateKey(addDiliDays("2026-03-01T05:00:00Z", -1))).toBe("2026-02-28");
  });

  it("throws on an invalid instant instead of returning Invalid Date", () => {
    expect(() => toDate("not a date")).toThrow(RangeError);
  });
});

describe("display formatting", () => {
  const instant = "2026-12-05T05:03:09Z"; // 14:03:09 in Dili

  it("formats date and 24h time in Dili for English", () => {
    expect(formatDate(instant, "en")).toBe("Dec 5, 2026");
    expect(formatTime(instant, "en")).toBe("14:03");
    expect(formatTime(instant, "en", { seconds: true })).toBe("14:03:09");
    expect(formatDateTime(instant, "en")).toBe("Dec 5, 2026, 14:03");
  });

  it("never renders midnight as 24:xx", () => {
    expect(formatTime("2026-12-04T15:05:00Z", "en")).toBe("00:05");
  });

  it("localises month names", () => {
    expect(formatDate(instant, "pt")).toMatch(/dez/i);
    expect(formatDate(instant, "tet")).toMatch(/dez/i);
    expect(formatDate(instant, "id")).toMatch(/des/i);
  });

  it("falls back to English for an unknown locale", () => {
    expect(formatDate(instant, "xx")).toBe("Dec 5, 2026");
  });

  it("provides locale-independent stamps", () => {
    expect(formatDiliStamp(instant)).toBe("2026-12-05 14:03:09");
    expect(toDiliIsoString(instant)).toBe("2026-12-05T14:03:09+09:00");
  });

  it("formats durations", () => {
    expect(formatDuration(30_000)).toBe("<1m");
    expect(formatDuration(45 * 60_000)).toBe("45m");
    expect(formatDuration(2 * HOUR + 5 * 60_000)).toBe("2h 05m");
    expect(formatDuration(3 * HOUR)).toBe("3h");
    expect(formatDuration(28 * HOUR)).toBe("1d 4h");
    expect(formatDuration(-90 * 60_000)).toBe("1h 30m");
  });
});

describe("SLA", () => {
  const now = new Date("2026-12-05T05:00:00Z");

  it("computes a deadline from elapsed hours", () => {
    expect(computeSlaDeadline("2026-12-05T00:00:00Z", 24).toISOString()).toBe("2026-12-06T00:00:00.000Z");
    expect(addHours(now, 0.5).toISOString()).toBe("2026-12-05T05:30:00.000Z");
  });

  it("classifies on-track, at-risk and breached", () => {
    expect(getSlaStatus(addHours(now, 5), now).state).toBe("ON_TRACK");
    expect(getSlaStatus(addHours(now, 1), now).state).toBe("AT_RISK");
    expect(getSlaStatus(addHours(now, 2), now).state).toBe("AT_RISK"); // boundary is inclusive
    expect(getSlaStatus(addHours(now, -0.01), now).state).toBe("BREACHED");
  });

  it("reports signed remaining time", () => {
    expect(getSlaStatus(addHours(now, 3), now).remainingMs).toBe(3 * HOUR);
    expect(getSlaStatus(addHours(now, -1), now).remainingMs).toBe(-HOUR);
  });
});

describe("date-only values (@db.Date)", () => {
  it("round-trips without shifting the day", () => {
    const date = parseDateOnly("2026-12-05");
    expect(date.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(formatDateOnly(date)).toBe("2026-12-05");
  });

  it("rejects impossible dates", () => {
    expect(() => parseDateOnly("2026-02-30")).toThrow(/real calendar/);
    expect(() => parseDateOnly("2026-2-3")).toThrow(RangeError);
  });

  it("displays the stored calendar day regardless of zone", () => {
    expect(formatDateOnlyDisplay(parseDateOnly("2026-12-05"), "en")).toBe("Dec 5, 2026");
  });

  it("takes today's calendar date from Dili, not from UTC", () => {
    // 16:30Z on the 4th is already the 5th in Dili.
    expect(formatDateOnly(todayInDili("2026-12-04T16:30:00Z"))).toBe("2026-12-05");
    expect(formatDateOnly(todayInDili("2026-12-04T14:30:00Z"))).toBe("2026-12-04");
  });

  it("counts days until expiry on the Dili calendar", () => {
    const now = "2026-12-04T16:30:00Z"; // Dili: 2026-12-05
    expect(daysUntil(parseDateOnly("2026-12-05"), now)).toBe(0);
    expect(daysUntil(parseDateOnly("2026-12-10"), now)).toBe(5);
    expect(daysUntil(parseDateOnly("2026-12-01"), now)).toBe(-4);
  });

  it("treats a batch as usable through the end of its expiry date", () => {
    const now = "2026-12-05T05:00:00Z";
    expect(isExpired(parseDateOnly("2026-12-05"), now)).toBe(false);
    expect(isExpired(parseDateOnly("2026-12-04"), now)).toBe(true);
    expect(isExpired(null, now)).toBe(false);
  });
});
