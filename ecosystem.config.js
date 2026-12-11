/**
 * PM2 process file: the web app and the Integration Hub worker.
 *
 *   npm ci && npx prisma migrate deploy && npm run build
 *   pm2 start ecosystem.config.js
 *   pm2 save && pm2 startup        # restart both after a reboot
 *
 * The environment (DATABASE_URL, REDIS_URL, AUTH_SECRET, ENCRYPTION_KEY …) comes from `.env` in this folder: Next.js
 * and the worker both read it themselves, so nothing secret is written in this file. (PORT, WEB_INSTANCES and
 * WORKER_INSTANCES are read from the shell that runs `pm2`, not from `.env`; use one env file for the web app and the
 * worker, i.e. `.env` — not a separate `.env.production` that only Next would read.) Check the running system with
 * `curl http://127.0.0.1:3000/api/health` or `npm run health` (exit code 0 = ok, 1 = degraded, 2 = down).
 *
 * Scaling: WEB_INSTANCES (default 2) web processes share the port in cluster mode; WORKER_INSTANCES (default 1) workers
 * cooperate through database claims, so more than one is safe. Per-key API rate limits live in Redis, so they hold
 * across web processes.
 */
const path = require("node:path");

const cwd = __dirname;
const count = (name, fallback) => {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

module.exports = {
  apps: [
    {
      name: "wms-web",
      cwd,
      script: path.join("node_modules", "next", "dist", "bin", "next"),
      args: `start --port ${count("PORT", 3000)}`,
      exec_mode: "cluster",
      instances: count("WEB_INSTANCES", 2),
      // Always production: starting without a flag must never run the development server code (weaker guards, no HSTS).
      env: { NODE_ENV: "production" },
      max_memory_restart: "1G",
      // Let requests in flight finish before a reload replaces the process.
      kill_timeout: 10_000,
      autorestart: true,
      exp_backoff_restart_delay: 200,
      out_file: path.join("logs", "web.out.log"),
      error_file: path.join("logs", "web.err.log"),
      merge_logs: true,
      time: true,
    },
    {
      name: "wms-worker",
      cwd,
      // tsx runs the TypeScript worker directly; it is a production dependency for exactly this reason.
      script: path.join("node_modules", "tsx", "dist", "cli.mjs"),
      args: path.join("src", "worker", "index.ts"),
      exec_mode: "fork",
      instances: count("WORKER_INSTANCES", 1),
      env: { NODE_ENV: "production" },
      max_memory_restart: "512M",
      // The worker finishes the deliveries in progress on SIGTERM (it gives itself 30 s).
      kill_timeout: 35_000,
      // Windows cannot deliver SIGTERM to a process: PM2 sends this message instead and the worker stops cleanly.
      shutdown_with_message: true,
      autorestart: true,
      exp_backoff_restart_delay: 500,
      out_file: path.join("logs", "worker.out.log"),
      error_file: path.join("logs", "worker.err.log"),
      merge_logs: true,
      time: true,
    },
  ],
};
