/**
 * Asks a running instance how it is: `npm run health [-- http://host:port]`.
 * Exit code 0 = ok, 1 = degraded (works, but Redis or the worker is missing), 2 = down or unreachable.
 * Usable from cron, a monitoring agent or a deploy script.
 */
const base = (process.argv[2] ?? process.env.HEALTH_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

try {
  const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(8_000), headers: { Accept: "application/json" } });
  const report = await response.json().catch(() => ({}));
  console.log(JSON.stringify(report));
  // Anything that is not a health answer (a proxy error page, a wrong service on the port) counts as down.
  if (!["ok", "degraded", "down"].includes(report.status) || response.status === 503 || report.status === "down") process.exit(2);
  process.exit(report.status === "ok" ? 0 : 1);
} catch (error) {
  console.log(JSON.stringify({ status: "down", error: error instanceof Error ? error.name : "error" }));
  process.exit(2);
}
