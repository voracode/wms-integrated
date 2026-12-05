import "dotenv/config";
import { defineConfig } from "prisma/config";

// Prisma 7: connection URL, migrations path and seed command live here rather
// than in schema.prisma. At runtime the app connects through a driver adapter
// (see src/lib/db.ts).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Empty fallback lets `prisma generate` (postinstall / CI) run without a
    // database; migrate/seed fail loudly if the URL is genuinely missing.
    url: process.env.DATABASE_URL ?? "",
  },
});
