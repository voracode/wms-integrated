import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "prisma/**/*.test.ts"],
    // Dates are rendered in Asia/Dili regardless of the host machine's zone;
    // running tests under a different TZ proves that nothing leaks through.
    env: { TZ: "America/Los_Angeles" },
  },
});
