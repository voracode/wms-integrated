import type { PrismaClient } from "@/generated/prisma/client";

import { getDiliParts } from "./datetime";
import type { Tx } from "./db";

/**
 * Business-number generator backed by DocumentSequence, e.g. GRN-DIL-2026-00007
 * or (scope GLOBAL) JE-2026-00012. The year is the Dili calendar year, so the
 * sequence restarts at 00001 on 1 January Dili time.
 *
 * The increment is a single atomic upsert, so concurrent callers can never
 * receive the same number. Call it INSIDE the transaction that uses the number:
 * if that transaction rolls back, the increment rolls back with it and no gap
 * appears.
 */
export async function nextNumber(
  client: PrismaClient | Tx,
  prefix: string,
  scope: string,
  when: Date = new Date(),
  width = 5,
): Promise<string> {
  const period = String(getDiliParts(when).year);
  const row = await client.documentSequence.upsert({
    where: { prefix_scope_period: { prefix, scope, period } },
    create: { prefix, scope, period, lastValue: 1 },
    update: { lastValue: { increment: 1 } },
  });
  const sequence = String(row.lastValue).padStart(width, "0");
  return scope === "GLOBAL" ? `${prefix}-${period}-${sequence}` : `${prefix}-${scope}-${period}-${sequence}`;
}
