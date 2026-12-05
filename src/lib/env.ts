import { z } from "zod";

/**
 * Typed, validated environment. Validation is lazy (first call) so `next build`
 * and `prisma generate` work without secrets, but the running app and workers
 * fail fast with a readable list of what is wrong.
 */

const positiveInt = (fallback: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().positive().max(max).default(fallback);

const postgresUrl = z
  .string()
  .min(1, "is required")
  .refine((v) => /^postgres(ql)?:\/\//.test(v), "must start with postgresql://");

const redisUrl = z
  .string()
  .min(1, "is required")
  .refine((v) => /^rediss?:\/\//.test(v), "must start with redis:// or rediss://");

const base64Key32 = z
  .string()
  .min(1, "is required (generate with: openssl rand -base64 32)")
  .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 random bytes encoded as base64");

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),

  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,

  AUTH_SECRET: z.string().min(32, "must be at least 32 characters (generate with: openssl rand -base64 32)"),
  AUTH_SESSION_MAX_AGE: positiveInt(60 * 60 * 8),

  ENCRYPTION_KEY: base64Key32,

  OUTBOX_POLL_INTERVAL_MS: positiveInt(2_000),
  OUTBOX_BATCH_SIZE: positiveInt(50, 1_000),
  WEBHOOK_MAX_ATTEMPTS: positiveInt(8, 25),
  WEBHOOK_BACKOFF_BASE_MS: positiveInt(5_000),
  WEBHOOK_BACKOFF_MAX_MS: positiveInt(3_600_000),
  WEBHOOK_TIMEOUT_MS: positiveInt(10_000),
  IDEMPOTENCY_TTL_HOURS: positiveInt(48),
  /** Consecutive failed deliveries after which an endpoint is switched off (the circuit breaker). */
  WEBHOOK_BREAKER_THRESHOLD: positiveInt(10, 1_000),
  /** Deliveries running at once in one worker process. */
  WEBHOOK_CONCURRENCY: positiveInt(10, 200),
  /** Feeds only return rows that have been unchanged this long, so a slow transaction that commits late is not skipped. */
  API_FEED_SETTLE_MS: z.coerce.number().int().min(0).max(300_000).default(5_000),
  /** Development / tests only: allow webhooks to private and loopback addresses and plain http. */
  WEBHOOK_ALLOW_PRIVATE_NETWORKS: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
});

export type Env = z.infer<typeof envSchema>;

type Source = Record<string, string | undefined>;

function formatIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `  • ${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n");
}

/** Parse an arbitrary source (used by tests). Throws with a readable message. */
export function parseEnv(source: Source): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${formatIssues(result.error)}`);
  }
  // The switch that turns the SSRF guard and https-only off must never reach a production server.
  if (result.data.NODE_ENV === "production" && result.data.WEBHOOK_ALLOW_PRIVATE_NETWORKS) {
    throw new Error("Invalid environment configuration:\n  • WEBHOOK_ALLOW_PRIVATE_NETWORKS: must be false in production (it disables the protection against calling private networks)");
  }
  return result.data;
}

let cached: Env | undefined;

/** Full validated environment for the running app / workers. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/**
 * Narrow accessors validate only what the caller needs, so the seed script or a
 * one-off job is not blocked by unrelated settings (e.g. no AUTH_SECRET in CI).
 */
function parseProcessEnv<T>(schema: z.ZodType<T>): T {
  const result = schema.safeParse(process.env);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${formatIssues(result.error)}`);
  }
  return result.data;
}

const databaseSchema = envSchema.pick({ DATABASE_URL: true });
const encryptionSchema = envSchema.pick({ ENCRYPTION_KEY: true });

export const getDatabaseUrl = (): string => parseProcessEnv(databaseSchema).DATABASE_URL;
export const getEncryptionKey = (): string => parseProcessEnv(encryptionSchema).ENCRYPTION_KEY;
