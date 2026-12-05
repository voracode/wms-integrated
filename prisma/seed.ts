/**
 * Database seed.  Run with:  npm run db:seed   (`npm run db:reset` re-seeds as well;
 * Prisma 7 no longer seeds automatically after a reset, so the script chains it)
 *
 *  • Master data is upserted, so re-running is safe and never resets passwords.
 *  • The demo dataset (POs, GRNs, stock, orders, shipments, RMA, counts…) is only
 *    created into an EMPTY database, in a single transaction.
 *
 * Environment:
 *   SEED_USER_PASSWORD           password for the seeded users (required)
 *   SEED_DEMO_DATA               "true" | "false" (default: true on a local database, never on a real one)
 *   SEED_CONFIRM_REAL_DATABASE   must be "true" to seed anything but a local development database; a real
 *                                database then gets ONLY the administrator account (12+ character password,
 *                                changed on first sign-in), no demo data and no demo API keys
 */
import "dotenv/config";

import { createClient } from "./seed/context";
import { seedDemoData } from "./seed/demo-data";
import { seedIntegration } from "./seed/integration";
import { seedMasterData } from "./seed/master-data";

const DEFAULT_DEV_PASSWORD = "ChangeMe!2026";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function databaseHost(): string | null {
  try {
    return new URL(process.env.DATABASE_URL ?? "").hostname;
  } catch {
    return null;
  }
}

/**
 * "Real" = anything that is not a development database on this machine: NODE_ENV=production, OR a database
 * on another host. The safety rules key off the DATABASE, not only off NODE_ENV, because a deployment script
 * that forgets NODE_ENV must not turn a server into a demo with known passwords.
 */
function readConfig() {
  const host = databaseHost();
  const local = host !== null && LOOPBACK_HOSTS.has(host);
  const real = process.env.NODE_ENV === "production" || !local;
  const password = process.env.SEED_USER_PASSWORD ?? "";

  if (!password) throw new Error("SEED_USER_PASSWORD is not set (see .env.example)");
  if (password.length < 10) throw new Error("SEED_USER_PASSWORD must be at least 10 characters");

  if (real) {
    if (process.env.SEED_CONFIRM_REAL_DATABASE !== "true") {
      throw new Error(
        `Refusing to seed ${host ?? "an unknown database"}: it is not a local development database. ` +
          "Set SEED_CONFIRM_REAL_DATABASE=true to confirm that this is intended.",
      );
    }
    if (password === DEFAULT_DEV_PASSWORD || password.length < 12) {
      throw new Error("Seeding a real database needs SEED_USER_PASSWORD of at least 12 characters that is not the development default");
    }
    if ((process.env.SEED_DEMO_DATA ?? "false").toLowerCase() === "true") {
      throw new Error("Demo data (fake orders, stock and shared demo passwords) is never created in a real database");
    }
  }

  const demo = !real && (process.env.SEED_DEMO_DATA ?? "true").toLowerCase() === "true";
  return { password, demo, real };
}

async function main(): Promise<void> {
  const { password, demo, real } = readConfig();
  const db = createClient();

  try {
    console.log("Seeding master data…");
    // A real database starts with one administrator, who must change the password on first sign-in.
    const refs = await seedMasterData(db, { password, adminOnly: real });

    // Demo API keys and webhooks are for development: a real deployment creates its own in the Integration Hub.
    let createdApiKeys: Awaited<ReturnType<typeof seedIntegration>>["createdApiKeys"] = [];
    if (!real) {
      console.log("Seeding integration hub…");
      ({ createdApiKeys } = await seedIntegration(db, refs));
    }
    if (createdApiKeys.length > 0) {
      // Printed immediately: if a later step fails the keys already exist, and
      // only their hashes are stored, so this is the only chance to see them.
      console.log("\nAPI keys — shown ONCE, only a hash is stored:");
      for (const { name, key } of createdApiKeys) console.log(`  ${name.padEnd(30)} ${key}`);
      console.log("");
    }

    if (demo) {
      console.log("Seeding demo transactions…");
      const { skipped } = await seedDemoData(db, refs);
      if (skipped) console.log("  Demo data already present — left untouched.");
    }

    await db.auditLog.create({
      data: {
        source: "SYSTEM",
        action: "system.seed",
        entityType: "Database",
        metadata: { demoData: demo, newApiKeys: createdApiKeys.length },
      },
    });

    const [warehouses, skus, bins, ledger, orders] = await Promise.all([
      db.warehouse.count(), db.sku.count(), db.bin.count(), db.stockLedger.count(), db.salesOrder.count(),
    ]);
    console.log(`\nDone: ${warehouses} warehouses, ${bins} bins, ${skus} SKUs, ${ledger} ledger rows, ${orders} sales orders.`);

    console.log("\nDemo users (shared password = SEED_USER_PASSWORD):");
    for (const user of Object.values(refs.users)) console.log(`  ${user.role.padEnd(22)} ${user.email}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
