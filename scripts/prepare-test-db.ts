/**
 * Creates (if needed) and prepares the isolated database used by the integration
 * tests: `<DATABASE_URL's database>_test`, fully migrated and seeded with master
 * data only (users, SKUs, bins…) — no demo transactions.
 *
 *   npm run test:integration
 */
import "dotenv/config";

import { execFileSync } from "node:child_process";

import { Client } from "pg";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is not set (copy .env.example to .env)");

const url = new URL(source);
const baseName = url.pathname.replace(/^\//, "");
if (!baseName) throw new Error("DATABASE_URL has no database name");

// This script DROPS a database. Two guards make sure it can only ever be the throwaway one:
//  1. only a server on this machine (a remote DATABASE_URL, e.g. copied from a server's .env, is refused);
//  2. the database the app points at must not itself be called *_test, so the one we drop is always a
//     different database from the one the app uses.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
if (!LOOPBACK.has(url.hostname) && process.env.ALLOW_REMOTE_TEST_DB !== "true") {
  throw new Error(`Refusing to prepare a test database on ${url.hostname}: not a local server (set ALLOW_REMOTE_TEST_DB=true to override).`);
}
if (baseName.endsWith("_test")) {
  throw new Error(`DATABASE_URL points at "${baseName}", which is a test database. Point it at the development database.`);
}
const testName = `${baseName}_test`;

async function ensureDatabase(): Promise<void> {
  const admin = new URL(source as string);
  admin.pathname = "/postgres";
  admin.search = "";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    // Identifier comes from our own URL and is validated; it cannot be a bind parameter.
    if (!/^[A-Za-z0-9_]+$/.test(testName)) throw new Error(`Unsafe database name: ${testName}`);
    // Always start from nothing: tests must never depend on what an earlier run left behind.
    await client.query(`DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`);
    await client.query(`CREATE DATABASE "${testName}"`);
    console.log(`recreated database ${testName}`);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const testUrl = new URL(source as string);
  testUrl.pathname = `/${testName}`;
  const env = { ...process.env, DATABASE_URL: testUrl.toString(), SEED_DEMO_DATA: "false" } as NodeJS.ProcessEnv;
  const shell = process.platform === "win32";
  const npx = shell ? "npx.cmd" : "npx";

  await ensureDatabase();
  execFileSync(npx, ["prisma", "migrate", "deploy"], { env, stdio: "inherit", shell });
  // Seed output (generated API keys) is not wanted here, but its errors must be visible.
  execFileSync(npx, ["tsx", "prisma/seed.ts"], { env, stdio: ["ignore", "ignore", "inherit"], shell });
  console.log(`test database ready: ${testName}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
