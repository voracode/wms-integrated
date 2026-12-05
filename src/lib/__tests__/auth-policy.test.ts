import { describe, expect, it } from "vitest";

import {
  isLocked,
  LOCKOUT_MINUTES,
  MAX_FAILED_ATTEMPTS,
  needsRevalidation,
  nextFailureState,
  normaliseEmail,
  SESSION_REVALIDATE_MS,
  sessionExpired,
} from "../auth/policy";

const now = new Date("2026-12-05T05:00:00Z");

describe("lockout policy", () => {
  it("counts failures without locking until the limit", () => {
    let failures = 0;
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
      const state = nextFailureState(failures, now);
      expect(state.lockedUntil).toBeNull();
      expect(state.failedLoginCount).toBe(i);
      failures = state.failedLoginCount;
    }
  });

  it("locks on the fifth failure for 15 minutes and resets the counter", () => {
    const state = nextFailureState(MAX_FAILED_ATTEMPTS - 1, now);
    expect(state.failedLoginCount).toBe(0);
    expect(state.lockedUntil?.toISOString()).toBe(new Date(now.getTime() + LOCKOUT_MINUTES * 60_000).toISOString());
  });

  it("reports a lock only while it is in the future", () => {
    const until = new Date(now.getTime() + 60_000);
    expect(isLocked(until, now)).toBe(true);
    expect(isLocked(until, new Date(until.getTime()))).toBe(false); // exactly at expiry
    expect(isLocked(until, new Date(until.getTime() + 1))).toBe(false);
    expect(isLocked(null, now)).toBe(false);
    expect(isLocked(undefined, now)).toBe(false);
  });

  it("walks the whole sequence: 4 misses, lock, wait, fresh start", () => {
    let state = { failedLoginCount: 0, lockedUntil: null as Date | null };
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) state = nextFailureState(state.failedLoginCount, now);
    expect(isLocked(state.lockedUntil, now)).toBe(true);

    const later = new Date(now.getTime() + (LOCKOUT_MINUTES + 1) * 60_000);
    expect(isLocked(state.lockedUntil, later)).toBe(false);
    expect(nextFailureState(state.failedLoginCount, later).failedLoginCount).toBe(1);
  });
});

describe("session revalidation", () => {
  it("re-checks missing or stale snapshots only", () => {
    const t = 1_000_000;
    expect(needsRevalidation(undefined, t)).toBe(true);
    expect(needsRevalidation(t - SESSION_REVALIDATE_MS + 1, t)).toBe(false);
    expect(needsRevalidation(t - SESSION_REVALIDATE_MS, t)).toBe(true);
  });
});

describe("absolute session lifetime", () => {
  const day = 24 * 3_600_000;
  it("expires a token after the cap no matter how recently it was used", () => {
    const t = 10 * day;
    expect(sessionExpired(t - day + 1, day, t)).toBe(false);
    expect(sessionExpired(t - day, day, t)).toBe(true);
  });
  it("treats a token without a sign-in time as expired", () => {
    expect(sessionExpired(undefined, day, 1)).toBe(true);
  });
});

describe("email normalisation", () => {
  it("trims and lower-cases", () => {
    expect(normaliseEmail("  Admin@WMS.Local ")).toBe("admin@wms.local");
  });
});
