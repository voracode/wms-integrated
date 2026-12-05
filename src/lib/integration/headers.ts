import type { Prisma } from "@/generated/prisma/client";

import { decryptSecret, encryptSecret } from "../crypto";

/**
 * Extra static headers of a webhook endpoint (typically a partner's API key). They are credentials, so they are stored
 * ENCRYPTED (AES-256-GCM, same key as the signing secrets) as `{ "enc": "<ciphertext>" }`; older rows holding a plain
 * JSON object are still read, and are re-encrypted the next time the endpoint is saved.
 */

export const MAX_CUSTOM_HEADERS = 20;
const NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** Headers the hub sets itself or that would let a header override the transport. */
const RESERVED = new Set(["host", "content-length", "content-type", "connection", "transfer-encoding", "te", "upgrade", "expect", "user-agent", "cookie", "set-cookie"]);

export type HeaderProblem = "headersTooMany" | "headerName" | "headerReserved" | "headerValue";

export function validateHeaders(headers: Record<string, string>): HeaderProblem | null {
  const entries = Object.entries(headers);
  if (entries.length > MAX_CUSTOM_HEADERS) return "headersTooMany";
  for (const [name, value] of entries) {
    if (!NAME.test(name)) return "headerName";
    const lower = name.toLowerCase();
    if (RESERVED.has(lower) || lower.startsWith("x-wms-")) return "headerReserved";
    // Visible Latin-1 only: Node refuses anything else, which would make every delivery of the endpoint fail.
    if (value.length === 0 || value.length > 1024 || !/^[\t\x20-\x7e\x80-\xff]*$/.test(value)) return "headerValue";
  }
  return null;
}

export function encodeHeaders(headers: Record<string, string>): Prisma.InputJsonValue | null {
  return Object.keys(headers).length === 0 ? null : { enc: encryptSecret(JSON.stringify(headers)) };
}

/** The headers of an endpoint, decrypted. Anything unreadable yields none rather than a failed delivery loop. */
export function decodeHeaders(stored: unknown): Record<string, string> {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const record = stored as Record<string, unknown>;
  let plain: unknown = record;
  if (typeof record.enc === "string") {
    try {
      plain = JSON.parse(decryptSecret(record.enc));
    } catch {
      return {};
    }
  }
  if (!plain || typeof plain !== "object" || Array.isArray(plain)) return {};
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(plain as Record<string, unknown>)) {
    if (typeof value === "string" && validateHeaders({ [name]: value }) === null) result[name] = value;
  }
  return result;
}

/** Header NAMES only (values stay secret) — what the admin screen may show. */
export function headerNames(stored: unknown): string[] {
  return Object.keys(decodeHeaders(stored)).sort();
}
