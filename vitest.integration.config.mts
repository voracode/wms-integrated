import "dotenv/config";

import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Integration tests run against a REAL PostgreSQL (the isolated `<db>_test`
 * created by scripts/prepare-test-db.ts), never against the development data.
 */
function testDatabaseUrl(): string {
  const source = process.env.DATABASE_URL;
  if (!source) throw new Error("DATABASE_URL is not set");
  const url = new URL(source);
  const name = url.pathname.replace(/^\//, "");
  // The tests write and delete freely: they may only ever target "<development database>_test".
  if (name.endsWith("_test")) throw new Error(`DATABASE_URL points at "${name}", which is a test database; point it at the development database.`);
  url.pathname = `/${name}_test`;
  return url.toString();
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // `import "server-only"` throws outside React Server Components; tests run in plain Node.
      "server-only": fileURLToPath(new URL("./src/test-support/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.integration.ts"],
    // One database, so files and tests run strictly one after another.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The webhook tests talk to a receiver on 127.0.0.1, which production settings would (rightly) refuse.
    env: { TZ: "America/Los_Angeles", DATABASE_URL: testDatabaseUrl(), WEBHOOK_ALLOW_PRIVATE_NETWORKS: "true", API_FEED_SETTLE_MS: "0" },
  },
});
