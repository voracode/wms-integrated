/**
 * Sign-in against a real PostgreSQL: the lockout must hold under concurrency, and a locked account must be
 * indistinguishable from a wrong password for the caller.
 *
 *   npm run test:integration
 */
import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDb } from "../../db";
import { authenticate } from "../authenticate";
import { LOCKOUT_MINUTES, MAX_FAILED_ATTEMPTS } from "../policy";

const db = getDb();
const PASSWORD = "correct horse battery staple";
const run = Date.now();

async function newUser(label: string) {
  return db.user.create({
    data: {
      email: `auth-${label}-${run}@wms.test`,
      name: `Auth test ${label}`,
      passwordHash: await hash(PASSWORD, 4),
      role: "OPERATOR",
    },
  });
}

afterAll(async () => {
  await db.$disconnect();
});

describe("account lockout", () => {
  let burstUser: Awaited<ReturnType<typeof newUser>>;
  beforeAll(async () => {
    burstUser = await newUser("burst");
  });

  it("limits a burst of parallel guesses to the allowed number, instead of evaluating all of them", async () => {
    const attempts = 40;
    const results = await Promise.all(Array.from({ length: attempts }, (_, i) => authenticate(burstUser.email, `wrong-${i}`)));

    // Attempts 1..4 are plain failures; the 5th sets the lock; everything after it is refused outright.
    const plain = results.filter((r) => r.status === "invalid").length;
    const locked = results.filter((r) => r.status === "locked").length;
    expect(plain).toBe(MAX_FAILED_ATTEMPTS - 1);
    expect(locked).toBe(attempts - (MAX_FAILED_ATTEMPTS - 1));

    const row = await db.user.findUniqueOrThrow({ where: { id: burstUser.id } });
    expect(row.lockedUntil).not.toBeNull();
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + (LOCKOUT_MINUTES - 1) * 60_000);
  });

  it("refuses the CORRECT password while locked, and accepts it once the lock has expired", async () => {
    expect((await authenticate(burstUser.email, PASSWORD)).status).toBe("locked");

    const afterLock = new Date(Date.now() + (LOCKOUT_MINUTES + 1) * 60_000);
    const ok = await authenticate(burstUser.email, PASSWORD, {}, afterLock);
    expect(ok.status).toBe("ok");

    const row = await db.user.findUniqueOrThrow({ where: { id: burstUser.id } });
    expect(row.failedLoginCount).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it("clears earlier failures after a successful sign-in", async () => {
    const user = await newUser("recover");
    for (let i = 0; i < MAX_FAILED_ATTEMPTS - 2; i++) expect((await authenticate(user.email, "nope")).status).toBe("invalid");
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).failedLoginCount).toBe(MAX_FAILED_ATTEMPTS - 2);

    expect((await authenticate(user.email, PASSWORD)).status).toBe("ok");
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).failedLoginCount).toBe(0);
  });

  it("reports an unknown address exactly like a wrong password", async () => {
    const unknown = await authenticate(`nobody-${run}@wms.test`, "whatever");
    const wrong = await authenticate((await newUser("plain")).email, "whatever");
    expect(unknown.status).toBe("invalid");
    expect(wrong.status).toBe("invalid");
  });

  it("does not reveal a disabled account to someone who does not know the password", async () => {
    const user = await newUser("disabled");
    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect((await authenticate(user.email, "wrong")).status).toBe("invalid");
    expect((await authenticate(user.email, PASSWORD)).status).toBe("disabled");
  });
});
