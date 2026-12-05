import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  generateWebhookSecret,
  sha256Hex,
  verifyApiKey,
} from "../crypto";
import { parseEnv } from "../env";

const key = randomBytes(32).toString("base64");

describe("secret encryption (AES-256-GCM)", () => {
  it("round-trips unicode text", () => {
    const secret = "whsec_Lorem-ipsum_ñ_日本語";
    expect(decryptSecret(encryptSecret(secret, key), key)).toBe(secret);
  });

  it("uses a fresh IV, so equal inputs encrypt differently", () => {
    expect(encryptSecret("same", key)).not.toBe(encryptSecret("same", key));
  });

  it("rejects tampered ciphertext", () => {
    const [version, iv, tag, ciphertext] = encryptSecret("top secret", key).split(":") as [string, string, string, string];
    const flipped = ciphertext.startsWith("A") ? `B${ciphertext.slice(1)}` : `A${ciphertext.slice(1)}`;
    expect(() => decryptSecret([version, iv, tag, flipped].join(":"), key)).toThrow();
  });

  it("rejects the wrong key and unknown formats", () => {
    const payload = encryptSecret("top secret", key);
    expect(() => decryptSecret(payload, randomBytes(32).toString("base64"))).toThrow();
    expect(() => decryptSecret("garbage", key)).toThrow(/format/);
    expect(() => encryptSecret("x", randomBytes(16).toString("base64"))).toThrow(/32 bytes/);
  });
});

describe("API keys", () => {
  it("generates unique prefixed keys whose hash verifies", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).toMatch(/^wms_[\w-]{8}_[\w-]{43}$/);
    expect(a.key.startsWith(`${a.keyPrefix}_`)).toBe(true);
    expect(a.key).not.toBe(b.key);
    expect(a.keyHash).toBe(sha256Hex(a.key));
    expect(a.keyHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("verifies only the exact key", () => {
    const { key: apiKey, keyHash } = generateApiKey();
    expect(verifyApiKey(apiKey, keyHash)).toBe(true);
    expect(verifyApiKey(`${apiKey}x`, keyHash)).toBe(false);
    expect(verifyApiKey(apiKey, "not-hex")).toBe(false);
  });

  it("generates webhook signing secrets", () => {
    expect(generateWebhookSecret()).toMatch(/^whsec_[\w-]{43}$/);
  });
});

describe("environment validation", () => {
  const valid = {
    DATABASE_URL: "postgresql://wms:pw@localhost:54330/wms?schema=public",
    REDIS_URL: "redis://localhost:63790",
    AUTH_SECRET: randomBytes(32).toString("base64"),
    ENCRYPTION_KEY: key,
  };

  it("applies defaults and coerces numbers", () => {
    const env = parseEnv({ ...valid, WEBHOOK_MAX_ATTEMPTS: "5" });
    expect(env.NODE_ENV).toBe("development");
    expect(env.WEBHOOK_MAX_ATTEMPTS).toBe(5);
    expect(env.OUTBOX_POLL_INTERVAL_MS).toBe(2000);
    expect(env.AUTH_SESSION_MAX_AGE).toBe(28_800);
  });

  it("lists every problem at once", () => {
    expect(() => parseEnv({ DATABASE_URL: "mysql://x", AUTH_SECRET: "short", ENCRYPTION_KEY: "abc" })).toThrow(
      /DATABASE_URL[\s\S]*REDIS_URL[\s\S]*AUTH_SECRET[\s\S]*ENCRYPTION_KEY/,
    );
  });

  it("requires a 32-byte encryption key", () => {
    expect(() => parseEnv({ ...valid, ENCRYPTION_KEY: randomBytes(16).toString("base64") })).toThrow(/32 random bytes/);
  });

  it("refuses to run production with the private-network webhook switch on", () => {
    expect(parseEnv({ ...valid, NODE_ENV: "development", WEBHOOK_ALLOW_PRIVATE_NETWORKS: "true" }).WEBHOOK_ALLOW_PRIVATE_NETWORKS).toBe(true);
    expect(() => parseEnv({ ...valid, NODE_ENV: "production", WEBHOOK_ALLOW_PRIVATE_NETWORKS: "true" })).toThrow(/WEBHOOK_ALLOW_PRIVATE_NETWORKS/);
    expect(parseEnv({ ...valid, NODE_ENV: "production" }).WEBHOOK_ALLOW_PRIVATE_NETWORKS).toBe(false);
  });
});
