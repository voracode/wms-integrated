import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

import { isPrivateAddress } from "./ssrf";

export interface PostResult {
  /** HTTP status, or null when no response was received. */
  status: number | null;
  /** First part of the response body (for the delivery log). */
  snippet: string;
  durationMs: number;
  /** Network-level failure (timeout, refused, blocked address…), or null. */
  error: string | null;
}

const MAX_SNIPPET_BYTES = 2000;

export interface PostInput {
  url: URL;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  /** Development / tests only. */
  allowPrivateNetworks: boolean;
}

/**
 * POST a JSON body and report what happened, never throwing. Two protections beyond a plain fetch:
 *  • the host name is resolved by OUR lookup function and every address it returns must be public, so a hostname
 *    that points at (or is rebound to) a private address is refused at connect time;
 *  • redirects are not followed (a 3xx is just a failure) and only the first 2 KB of the response is read.
 */
export function postJson(input: PostInput): Promise<PostResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    // A holder: `finish` may run before the timer exists (a blocked address fails synchronously).
    const clock: { timer?: ReturnType<typeof setTimeout> } = {};
    const finish = (result: Omit<PostResult, "durationMs">) => {
      if (settled) return;
      settled = true;
      clearTimeout(clock.timer);
      resolve({ ...result, durationMs: Date.now() - started });
    };

    const lookup = (hostname: string, options: unknown, callback: (...args: unknown[]) => void): void => {
      dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses: LookupAddress[]) => {
        if (error) return callback(error);
        if (!input.allowPrivateNetworks && addresses.some((a) => isPrivateAddress(a.address))) {
          return callback(Object.assign(new Error("blocked: the host resolves to a private address"), { code: "EBLOCKED" }));
        }
        const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
        return wantsAll ? callback(null, addresses) : callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    };

    // Plain http (a signed body in the clear) is a development convenience, never allowed otherwise, whatever is stored.
    if (input.url.protocol !== "https:" && !input.allowPrivateNetworks) {
      finish({ status: null, snippet: "", error: "EBLOCKED: plain http is only allowed in development" });
      return;
    }
    // An address typed straight into the URL never goes through a DNS lookup, so it must be judged here.
    const bareHost = input.url.hostname.startsWith("[") ? input.url.hostname.slice(1, -1) : input.url.hostname;
    if (!input.allowPrivateNetworks && isIP(bareHost) !== 0 && isPrivateAddress(bareHost)) {
      finish({ status: null, snippet: "", error: "EBLOCKED: blocked: the address is private" });
      return;
    }

    const transport = input.url.protocol === "https:" ? https : http;
    const request = transport.request(
      input.url,
      {
        method: "POST",
        headers: { ...input.headers, "Content-Length": String(Buffer.byteLength(input.body)) },
        lookup: lookup as never,
        // One request per connection: nothing is reused across endpoints or retries.
        agent: false,
        timeout: input.timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          if (size < MAX_SNIPPET_BYTES) chunks.push(chunk.subarray(0, MAX_SNIPPET_BYTES - size));
          size += chunk.length;
          if (size > MAX_SNIPPET_BYTES * 4) response.destroy();
        });
        const done = () => finish({ status: response.statusCode ?? null, snippet: Buffer.concat(chunks).toString("utf8").slice(0, MAX_SNIPPET_BYTES), error: null });
        response.on("end", done);
        response.on("close", done);
        response.on("error", done);
      },
    );
    // The socket timeout above only covers idleness; this one caps the whole exchange.
    clock.timer = setTimeout(() => {
      request.destroy(new Error(`timeout after ${input.timeoutMs} ms`));
    }, input.timeoutMs + 500);
    request.on("timeout", () => request.destroy(new Error(`timeout after ${input.timeoutMs} ms`)));
    request.on("error", (error: Error & { code?: string }) => finish({ status: null, snippet: "", error: `${error.code ? `${error.code}: ` : ""}${error.message}`.slice(0, 300) }));
    request.end(input.body);
  });
}
