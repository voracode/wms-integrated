import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z, type ZodType } from "zod";

import en from "../../../../messages/en.json";
import { clientIpFrom } from "../../client-ip";
import { DomainError, type Actor } from "../../domain";
import type { ApiScope } from "../catalog";

import { authenticateApiKey, extractKey, type ApiPrincipal } from "./auth";
import { abandonIdempotent, beginIdempotent, completeIdempotent, hashRequest, KEY_SHAPE } from "./idempotency";
import { checkRate } from "./rate-limit";
import { apiActor } from "./system-actor";

/**
 * Wrapper for every /api/v1 route. In order:
 *   request id → authenticate (401) → scope (403) → rate limit (429) → read + validate the body (400/413/415)
 *   → idempotency (POST with Idempotency-Key) → the handler → uniform JSON response.
 * Success: `{ "data": … }`. Failure: `{ "error": { "code", "message", "details?", "requestId" } }`. Nothing here ever
 * returns a stack trace or an internal message: unexpected errors become a generic 500 carrying only the request id.
 */

export const MAX_BODY_BYTES = 1_000_000;

export interface ApiRequestContext<Params> {
  principal: ApiPrincipal;
  actor: Actor;
  requestId: string;
  ip: string | null;
  params: Params;
  query: URLSearchParams;
}

export interface ApiResult {
  status?: number;
  data: unknown;
  headers?: Record<string, string>;
}

export interface RouteOptions<Body> {
  /** The caller's key must hold this scope. */
  scope: ApiScope;
  /** Zod schema of the JSON body (omit for requests without one). */
  body?: ZodType<Body>;
}

const REQUEST_ID = /^[A-Za-z0-9_\-:.]{8,80}$/;
/** Requests per minute and caller address that present no valid key (guessing is not free, but a typo is harmless). */
const UNAUTHENTICATED_PER_MINUTE = 120;

/**
 * The body as text, read through a counter that stops at `max` bytes, so a request that omits Content-Length (chunked
 * transfer) cannot make the server buffer an unbounded amount. null = too large.
 */
async function readLimited(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function messageFor(code: string, params: Record<string, string | number>): string {
  const template = (en.errors as Record<string, string>)[code];
  if (!template || /,\s*(plural|select)/.test(template)) return code;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ""));
}

/** HTTP status of a business error. */
function statusFor(code: string): number {
  if (code === "notFound" || code === "awbUnknown") return 404;
  if (code === "forbidden") return 403;
  if (code === "invalidState" || code.endsWith("Duplicate") || code === "awbAlreadyOnManifest") return 409;
  return 422;
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
}

export function apiRoute<Body = undefined, Params = Record<string, string>>(
  options: RouteOptions<Body>,
  handler: (context: ApiRequestContext<Params>, body: Body) => Promise<ApiResult>,
) {
  return async (request: NextRequest, routeContext: { params: Promise<Params> }): Promise<Response> => {
    const supplied = request.headers.get("x-request-id");
    const requestId = supplied && REQUEST_ID.test(supplied) ? supplied : randomUUID();
    const base: Record<string, string> = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Request-Id": requestId };
    const fail = (status: number, code: string, message: string, extra: Record<string, string> = {}, details?: unknown) =>
      json(status, { error: { code, message, ...(details === undefined ? {} : { details }), requestId } }, { ...base, ...extra });

    try {
      // 1. Who is calling.
      const ip = clientIpFrom(request.headers);
      const key = extractKey(request.headers.get("authorization"), request.headers.get("x-api-key"));
      const principal = await authenticateApiKey(key, ip);
      if (!principal) {
        // Failed sign-ins are counted too (per caller address), so guessing keys is not free.
        const guesses = await checkRate(`anon:${ip ?? "unknown"}`, UNAUTHENTICATED_PER_MINUTE);
        if (!guesses.allowed) return fail(429, "rate_limited", "Too many requests.", { "Retry-After": String(guesses.resetSeconds) });
        return fail(401, "unauthorized", "A valid API key is required.", { "WWW-Authenticate": 'Bearer realm="wms-api"' });
      }

      // 2. How often (every authenticated request counts, including ones the key is not allowed to make).
      const rate = await checkRate(principal.keyId, principal.rateLimitPerMinute);
      const rateHeaders = { "RateLimit-Limit": String(rate.limit), "RateLimit-Remaining": String(rate.remaining), "RateLimit-Reset": String(rate.resetSeconds) };
      if (!rate.allowed) return fail(429, "rate_limited", "Too many requests.", { ...rateHeaders, "Retry-After": String(rate.resetSeconds) });

      // 3. What the key may do.
      if (!principal.scopes.includes(options.scope)) return fail(403, "insufficient_scope", `This key lacks the "${options.scope}" scope.`, rateHeaders);

      // 4. The body.
      let raw = "";
      let body = undefined as Body;
      if (options.body) {
        if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return fail(415, "unsupported_media_type", "Send the body as application/json.", rateHeaders);
        const declared = Number(request.headers.get("content-length") ?? "0");
        if (declared > MAX_BODY_BYTES) return fail(413, "payload_too_large", `The body may be at most ${MAX_BODY_BYTES} bytes.`, rateHeaders);
        const read = await readLimited(request, MAX_BODY_BYTES);
        if (read === null) return fail(413, "payload_too_large", `The body may be at most ${MAX_BODY_BYTES} bytes.`, rateHeaders);
        raw = read;
        // PostgreSQL cannot store a NUL character: refuse it here instead of failing deep inside a transaction.
        if (raw.includes("\u0000") || raw.includes("\\u0000")) return fail(400, "invalid_json", "The body contains a NUL character.", rateHeaders);
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(raw);
        } catch {
          return fail(400, "invalid_json", "The body is not valid JSON.", rateHeaders);
        }
        const parsed = options.body.safeParse(parsedJson);
        if (!parsed.success) {
          return fail(400, "validation_failed", "The request body is not valid.", rateHeaders, parsed.error.issues.slice(0, 25).map((issue) => ({ path: issue.path.join("."), message: issue.message })));
        }
        body = parsed.data;
      }

      // 5. Idempotency (POST only, and only when the caller sends a key).
      const url = new URL(request.url);
      const idempotencyKey = request.method === "POST" ? request.headers.get("idempotency-key") : null;
      let idempotencyId: string | null = null;
      if (idempotencyKey !== null) {
        if (!KEY_SHAPE.test(idempotencyKey)) return fail(400, "invalid_idempotency_key", "Idempotency-Key must be 8-128 characters: letters, digits and _ - : .", rateHeaders);
        const started = await beginIdempotent(principal.keyId, idempotencyKey, `${request.method} ${url.pathname}`, hashRequest(request.method, url.pathname, raw));
        if (started.state === "replay") return json(started.status, started.body, { ...base, ...rateHeaders, "Idempotent-Replayed": "true" });
        if (started.state === "conflict") return fail(409, "request_in_progress", "A request with this Idempotency-Key is still running.", { ...rateHeaders, "Retry-After": "2" });
        if (started.state === "mismatch") return fail(422, "idempotency_key_reused", "This Idempotency-Key was already used for a different request.", rateHeaders);
        idempotencyId = started.id;
      }

      // 6. The work.
      const params = (await routeContext.params) as Params;
      if (Object.values(params as Record<string, string>).some((value) => value.includes("\u0000"))) return fail(404, "notFound", "Not found.", rateHeaders);
      const actor = await apiActor(principal, requestId, ip);
      try {
        const result = await handler({ principal, actor, requestId, ip, params, query: url.searchParams }, body);
        const status = result.status ?? 200;
        const payload = { data: result.data };
        if (idempotencyId) await completeIdempotent(idempotencyId, status, payload);
        return json(status, payload, { ...base, ...rateHeaders, ...result.headers });
      } catch (error) {
        if (error instanceof DomainError) {
          // A business refusal is a deterministic answer: it is stored, so a retry gets the same refusal.
          const status = statusFor(error.code);
          const payload = { error: { code: error.code, message: messageFor(error.code, error.params), requestId } };
          if (idempotencyId) await completeIdempotent(idempotencyId, status, payload);
          return json(status, payload, { ...base, ...rateHeaders });
        }
        if (idempotencyId) await abandonIdempotent(idempotencyId).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      // Name and code only: the message of a database error can quote the values of the request (customer data).
      console.error(`[api] ${request.method} ${new URL(request.url).pathname} ${requestId} ${error instanceof Error ? error.name : "error"} ${(error as { code?: string } | null)?.code ?? ""}`);
      return fail(500, "internal_error", "Something went wrong on our side. Quote the request id if you contact support.");
    }
  };
}

/** Page size and cursor of list endpoints. */
export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

/** Opaque cursor = base64url of "<ISO time>|<id>"; stable under inserts, never exposes offsets. */
export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) && id && /^[0-9a-f-]{36}$/i.test(id) ? { at, id } : null;
}
