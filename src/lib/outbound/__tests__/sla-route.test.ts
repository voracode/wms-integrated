import { describe, expect, it } from "vitest";

import { assignRoute, binVisits, groupByBin, routeOrder } from "../route";
import { compareForQueue, describeMinutes, minutesToDue, slaState } from "../sla";

const NOW = new Date("2026-12-05T10:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe("SLA state", () => {
  it("is breached once the deadline has passed, at risk inside the window, otherwise OK", () => {
    expect(slaState(at(-1), NOW, 120)).toBe("BREACHED");
    expect(slaState(at(0), NOW, 120)).toBe("AT_RISK"); // due this very minute is not yet late
    expect(slaState(at(120), NOW, 120)).toBe("AT_RISK"); // the window edge belongs to the risk side
    expect(slaState(at(121), NOW, 120)).toBe("OK");
  });

  it("honours a custom at-risk window and measures minutes with a floor", () => {
    expect(slaState(at(45), NOW, 30)).toBe("OK");
    expect(slaState(at(29), NOW, 30)).toBe("AT_RISK");
    expect(minutesToDue(new Date(NOW.getTime() + 90_000), NOW)).toBe(1);
    expect(minutesToDue(new Date(NOW.getTime() - 90_000), NOW)).toBe(-2);
  });

  it("describes durations without sign", () => {
    expect(describeMinutes(135)).toEqual({ hours: 2, minutes: 15 });
    expect(describeMinutes(-45)).toEqual({ hours: 0, minutes: 45 });
  });
});

describe("queue order", () => {
  const order = (id: string, minutes: number, priority: "LOW" | "NORMAL" | "HIGH" | "URGENT") => ({ id, slaDueAt: at(minutes), priority });

  it("works the earliest deadline first, then the higher priority, then a stable id", () => {
    const sorted = [order("c", 60, "LOW"), order("b", 10, "NORMAL"), order("a", 10, "URGENT"), order("d", -30, "LOW")].sort(compareForQueue);
    expect(sorted.map((o) => o.id)).toEqual(["d", "a", "b", "c"]);
    const tie = [order("y", 5, "NORMAL"), order("x", 5, "NORMAL")].sort(compareForQueue);
    expect(tie.map((o) => o.id)).toEqual(["x", "y"]);
  });
});

describe("pick route", () => {
  const stop = (id: string, binCode: string, pickSequence: number) => ({ id, binCode, pickSequence });

  it("walks the bins in sequence and leaves bins that are off the route (sequence 0) for last", () => {
    const stops = [stop("t1", "C-01-1", 90), stop("t2", "STG-ODD", 0), stop("t3", "A-01-1", 10), stop("t4", "B-04-2", 55)];
    expect(routeOrder(stops).map((s) => s.id)).toEqual(["t3", "t4", "t1", "t2"]);
  });

  it("is deterministic when sequences tie", () => {
    const stops = [stop("t2", "A-02-1", 10), stop("t1", "A-01-1", 10), stop("t3", "A-01-1", 10)];
    expect(routeOrder(stops).map((s) => s.id)).toEqual(["t1", "t3", "t2"]);
    expect(routeOrder([...stops].reverse()).map((s) => s.id)).toEqual(["t1", "t3", "t2"]);
  });

  it("numbers the stops from 1 and counts bin visits so one shelf serving several orders is one stop", () => {
    const stops = [stop("t1", "A-01-1", 10), stop("t2", "A-01-1", 10), stop("t3", "A-02-1", 20)];
    expect([...assignRoute(stops)]).toEqual([["t1", 1], ["t2", 2], ["t3", 3]]);
    const ordered = routeOrder(stops);
    expect(groupByBin(ordered).map((g) => [g.binCode, g.stops.length])).toEqual([["A-01-1", 2], ["A-02-1", 1]]);
    expect(binVisits(ordered)).toBe(2);
    expect(binVisits([])).toBe(0);
  });
});
