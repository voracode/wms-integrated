import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "../../src/generated/prisma/client";
import { getDiliParts } from "../../src/lib/datetime";

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
export type Decimal = Prisma.Decimal;

export const D = (value: number | string | Decimal): Decimal => new Prisma.Decimal(value);

export function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set (copy .env.example to .env)");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

// ── time ─────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

export const daysAgo = (days: number, from: Date = new Date()): Date => new Date(from.getTime() - days * DAY_MS);
export const minutesAgo = (minutes: number, from: Date = new Date()): Date => new Date(from.getTime() - minutes * 60_000);
export const hoursAgo = (hours: number, from: Date = new Date()): Date => new Date(from.getTime() - hours * 3_600_000);

/** Date-only value (00:00Z) for the Dili calendar day that is `days` from today. */
export function dateOnlyFromToday(days: number, now: Date = new Date()): Date {
  const p = getDiliParts(now);
  return new Date(Date.UTC(p.year, p.month - 1, p.day + days));
}

// ── determinism ──────────────────────────────────────────────────────────────

/** Small seeded PRNG (mulberry32) so the demo data is identical on every run. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const randInt = (rng: () => number, min: number, max: number): number =>
  Math.floor(rng() * (max - min + 1)) + min;

/** Valid EAN-13 from 12 digits (GS1 200–299 prefixes are reserved for in-house use). */
export function ean13(first12: string): string {
  if (!/^\d{12}$/.test(first12)) throw new Error(`EAN-13 needs 12 digits, got "${first12}"`);
  const sum = [...first12].reduce((acc, digit, i) => acc + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
  return `${first12}${(10 - (sum % 10)) % 10}`;
}

// ── business numbers ─────────────────────────────────────────────────────────

/**
 * Atomic business-number generator backed by DocumentSequence, e.g.
 * GRN-DIL-2026-00007 or (scope GLOBAL) SO-2026-00012. The year is the Dili year.
 */
export { nextNumber } from "../../src/lib/numbering";
