import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { getEncryptionKey } from "./env";

/**
 * Secrets handling for the Integration Hub.
 *  • Webhook signing secrets must be recoverable (HMAC needs the raw value), so
 *    they are encrypted at rest with AES-256-GCM.
 *  • API keys only need to be *verified*, so only a SHA-256 hash is stored — the
 *    full key is shown to the admin exactly once at creation time.
 */

const ALGORITHM = "aes-256-gcm";
const FORMAT_VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function resolveKey(keyBase64?: string): Buffer {
  const key = Buffer.from(keyBase64 ?? getEncryptionKey(), "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must decode to exactly 32 bytes");
  return key;
}

/** Encrypt to a self-describing string: `v1:<iv>:<authTag>:<ciphertext>` (base64url). */
export function encryptSecret(plaintext: string, keyBase64?: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, resolveKey(keyBase64), iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT_VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(":");
}

/** Reverse of encryptSecret. Throws if the payload was tampered with or the key is wrong. */
export function decryptSecret(payload: string, keyBase64?: string): string {
  const [version, iv, tag, ciphertext] = payload.split(":");
  // An empty secret encrypts to an empty ciphertext segment, which is valid; a MISSING segment is not.
  if (version !== FORMAT_VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error("Unsupported encrypted secret format");
  }
  const authTag = Buffer.from(tag, "base64url");
  // Without a fixed length Node accepts a truncated tag, which weakens GCM authentication.
  if (authTag.length !== TAG_BYTES) throw new Error("Unsupported encrypted secret format");
  const decipher = createDecipheriv(ALGORITHM, resolveKey(keyBase64), Buffer.from(iv, "base64url"), { authTagLength: TAG_BYTES });
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface GeneratedApiKey {
  /** Full secret — show once, never store. Format: wms_<id>_<secret>. */
  key: string;
  /** Lookup handle stored in plain text and shown in the UI: wms_<id>. */
  keyPrefix: string;
  /** SHA-256 of the full key; what the database keeps. */
  keyHash: string;
}

export function generateApiKey(namespace = "wms"): GeneratedApiKey {
  const id = randomBytes(6).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const keyPrefix = `${namespace}_${id}`;
  const key = `${keyPrefix}_${secret}`;
  return { key, keyPrefix, keyHash: sha256Hex(key) };
}

/** Constant-time comparison of a presented key against the stored hash. */
export function verifyApiKey(presentedKey: string, storedHash: string): boolean {
  const presented = Buffer.from(sha256Hex(presentedKey), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}

/** Random signing secret for a webhook endpoint (shown once to the admin). */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}
