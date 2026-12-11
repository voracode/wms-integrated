/**
 * Integration Hub worker: sends webhooks and publishes the outbox.
 *
 *   npm run worker
 *
 * Runs as its own process next to the web app (PM2 in production). Several can run at once. Stops cleanly on
 * SIGINT / SIGTERM, finishing the deliveries in progress.
 */
import "dotenv/config";

import { getDb } from "../lib/db";
import { startHub } from "../lib/integration/runtime";

const hub = startHub();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[hub] ${signal} received, stopping…`);
  const force = setTimeout(() => process.exit(1), 30_000);
  force.unref();
  try {
    await hub.stop();
    await getDb().$disconnect();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// PM2 on Windows stops a process with this message (there is no SIGTERM there).
process.on("message", (message) => {
  if (message === "shutdown") void shutdown("shutdown message");
});
process.on("unhandledRejection", (reason) => console.error("[hub] unhandled rejection", reason));
