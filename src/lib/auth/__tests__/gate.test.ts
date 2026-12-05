import { describe, expect, it } from "vitest";

import { Gate } from "../gate";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Gate", () => {
  it("never runs more than `limit` tasks at once and serves the queue in arrival order", async () => {
    const gate = new Gate(2, 10);
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    const releases: (() => void)[] = [];

    const job = (id: number) =>
      gate.run(async () => {
        running++;
        peak = Math.max(peak, running);
        order.push(id);
        await new Promise<void>((resolve) => releases.push(resolve));
        running--;
        return id;
      });

    const all = [1, 2, 3, 4, 5].map(job);
    await tick();
    expect(running).toBe(2);
    expect(gate.queued).toBe(3);

    while (releases.length > 0 || running > 0) {
      releases.shift()?.();
      await tick();
    }
    expect(await Promise.all(all)).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses work beyond the queue without running it", async () => {
    const gate = new Gate(1, 1);
    const releases: (() => void)[] = [];
    let ran = 0;
    const slow = () => gate.run(async () => { ran++; await new Promise<void>((r) => releases.push(r)); return "done"; });

    const first = slow();
    const second = slow(); // queued
    const third = await slow(); // queue full
    expect(third).toBeNull();

    while (releases.length > 0) { releases.shift()?.(); await tick(); }
    expect(await first).toBe("done");
    expect(await second).toBe("done");
    expect(ran).toBe(2);
  });

  it("frees the slot when a task throws", async () => {
    const gate = new Gate(1, 0);
    await expect(gate.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await gate.run(async () => "next")).toBe("next");
  });
});
