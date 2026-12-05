import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "@/generated/prisma/client";

import { getDatabaseUrl } from "./env";

/** Interactive-transaction client; pass it to services so they join a caller's transaction. */
export type Tx = Prisma.TransactionClient;
export type Db = PrismaClient;

const globalForPrisma = globalThis as unknown as { __wmsPrisma?: PrismaClient };

function createClient(): PrismaClient {
  // Prisma 7 talks to PostgreSQL through a driver adapter (node-postgres).
  const adapter = new PrismaPg({ connectionString: getDatabaseUrl() });
  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    // Prisma's defaults (2 s to get a connection, 5 s to finish) are too tight for a receipt with
    // hundreds of lines or serial numbers; a timeout would roll the whole receipt back.
    transactionOptions: { maxWait: 10_000, timeout: 60_000 },
  });
}

/**
 * Process-wide PrismaClient. Created lazily so importing a module never opens a
 * connection (or demands DATABASE_URL) at build time, and cached on globalThis
 * so Next.js hot-reload does not leak connection pools in development.
 */
export function getDb(): PrismaClient {
  globalForPrisma.__wmsPrisma ??= createClient();
  return globalForPrisma.__wmsPrisma;
}
