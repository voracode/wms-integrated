import { createHmac } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { generateApiKey } from "../../crypto";
import { extractKey } from "../api/auth";
import { decodeCursor, encodeCursor } from "../api/handler";
import { hashRequest, KEY_SHAPE } from "../api/idempotency";
import { backoffDelayMs } from "../backoff";
import { API_SCOPES, EVENT_TYPES, isApiScope, isEventType, subscribesTo } from "../catalog";
import { decodeHeaders, encodeHeaders, headerNames, validateHeaders } from "../headers";
import { signWebhook, verifyWebhookSignature } from "../signature";
import { isPrivateAddress, validateWebhookUrl } from "../ssrf";

describe("webhook signatures", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ id: "evt_1", type: "order.shipped" });

  it("signs `<timestamp>.<body>` with HMAC-SHA256 and verifies it", () => {
    const header = signWebhook(secret, 1_800_000_000, body);
    expect(header).toBe(`t=1800000000,v1=${createHmac("sha256", secret).update(`1800000000.${body}`).digest("hex")}`);
    expect(verifyWebhookSignature(secret, header, body, 1_800_000_010)).toBe(true);
  });

  it("rejects a tampered body, a wrong secret, an old timestamp and malformed headers", () => {
    const header = signWebhook(secret, 1_800_000_000, body);
    expect(verifyWebhookSignature(secret, header, `${body} `, 1_800_000_010)).toBe(false);
    expect(verifyWebhookSignature("another", header, body, 1_800_000_010)).toBe(false);
    expect(verifyWebhookSignature(secret, header, body, 1_800_000_000 + 301)).toBe(false); // replayed later
    expect(verifyWebhookSignature(secret, header, body, 1_800_000_000 - 301)).toBe(false); // from the future
    for (const bad of [null, "", "garbage", "t=abc,v1=00", "t=1800000000", "t=1800000000,v1=zz", `t=1800000000,v1=${"0".repeat(64)}`]) {
      expect(verifyWebhookSignature(secret, bad, body, 1_800_000_010)).toBe(false);
    }
  });

  it("accepts any of several v1 values (secret rotation overlap on the receiver's side)", () => {
    const good = signWebhook(secret, 1_800_000_000, body).split("v1=")[1]!;
    const header = `t=1800000000,v1=${"a".repeat(64)},v1=${good}`;
    expect(verifyWebhookSignature(secret, header, body, 1_800_000_001)).toBe(true);
  });
});

describe("retry back-off", () => {
  const middle = () => 0.5; // jitter factor exactly 1.0

  it("doubles each time and never exceeds the cap", () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffDelayMs(n, 5_000, 3_600_000, middle))).toEqual([5_000, 10_000, 20_000, 40_000, 80_000]);
    expect(backoffDelayMs(30, 5_000, 3_600_000, middle)).toBe(3_600_000);
    expect(backoffDelayMs(1_000, 5_000, 3_600_000, () => 0.99)).toBe(3_600_000);
  });

  it("jitters by ±20 % so simultaneous failures do not retry together", () => {
    expect(backoffDelayMs(3, 10_000, 3_600_000, () => 0)).toBe(32_000);
    expect(backoffDelayMs(3, 10_000, 3_600_000, () => 1)).toBe(48_000);
    expect(backoffDelayMs(0, 1_000, 10_000, middle)).toBe(1_000);
  });
});

describe("outbound URL safety", () => {
  const strict = { allowPrivateNetworks: false };

  it("recognises addresses that must never be called", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::1", "ff02::1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    expect(isPrivateAddress("not-an-ip")).toBe(true); // when in doubt, refuse
  });

  it("accepts public https URLs and refuses the dangerous ones when the strict rules apply", () => {
    expect(validateWebhookUrl("https://erp.example.com/hooks/wms", strict).ok).toBe(true);
    const refused: [string, string][] = [
      ["http://erp.example.com/hook", "urlNotHttps"],
      ["https://user:pass@erp.example.com/hook", "urlCredentials"],
      ["https://127.0.0.1/hook", "urlPrivate"],
      ["https://[::1]/hook", "urlPrivate"],
      ["https://169.254.169.254/latest/meta-data", "urlPrivate"],
      ["https://localhost/hook", "urlPrivate"],
      ["https://db.internal/hook", "urlPrivate"],
      ["ftp://example.com/hook", "urlInvalid"],
      ["not a url", "urlInvalid"],
      [`https://example.com/${"a".repeat(2100)}`, "urlTooLong"],
    ];
    for (const [url, problem] of refused) expect(validateWebhookUrl(url, strict), url).toEqual({ ok: false, problem });
  });

  it("lets development use http and loopback only when explicitly allowed", () => {
    expect(validateWebhookUrl("http://127.0.0.1:4000/hook", { allowPrivateNetworks: true }).ok).toBe(true);
    expect(validateWebhookUrl("http://127.0.0.1:4000/hook", strict).ok).toBe(false);
  });
});

describe("custom webhook headers", () => {
  beforeAll(() => {
    // A throw-away key for the encryption helpers (unit tests do not read .env).
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  it("validates names and values", () => {
    expect(validateHeaders({ "X-Partner-Key": "abc123", Authorization: "Bearer x" })).toBeNull();
    expect(validateHeaders({ "bad name": "x" })).toBe("headerName");
    expect(validateHeaders({ Host: "evil.example" })).toBe("headerReserved");
    expect(validateHeaders({ "X-WMS-Signature": "forged" })).toBe("headerReserved");
    expect(validateHeaders({ "X-Ok": "line\r\nInjected: yes" })).toBe("headerValue");
    expect(validateHeaders({ "X-Empty": "" })).toBe("headerValue");
    expect(validateHeaders(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-H${i}`, "v"])))).toBe("headersTooMany");
  });

  it("stores them encrypted, reads them back, and exposes only the names", () => {
    const stored = encodeHeaders({ "X-Partner-Key": "super-secret-value" });
    expect(JSON.stringify(stored)).not.toContain("super-secret-value");
    expect(decodeHeaders(stored)).toEqual({ "X-Partner-Key": "super-secret-value" });
    expect(headerNames(stored)).toEqual(["X-Partner-Key"]);
    expect(encodeHeaders({})).toBeNull();
  });

  it("still reads a legacy plain object, and survives garbage", () => {
    expect(decodeHeaders({ "X-Old": "plain" })).toEqual({ "X-Old": "plain" });
    expect(decodeHeaders({ enc: "v1:not:valid:data" })).toEqual({});
    expect(decodeHeaders(null)).toEqual({});
    expect(decodeHeaders([1, 2])).toEqual({});
    expect(decodeHeaders({ Host: "x", "X-Ok": "1" })).toEqual({ "X-Ok": "1" }); // a reserved name never gets through
  });
});

describe("API key handling", () => {
  it("accepts a key only in the Authorization header or X-API-Key, and only in the real shape", () => {
    const { key } = generateApiKey();
    expect(extractKey(`Bearer ${key}`, null)).toBe(key);
    expect(extractKey(`bearer   ${key}`, null)).toBe(key);
    expect(extractKey(null, key)).toBe(key);
    for (const bad of [null, "", "Bearer", "Basic abc", `Bearer ${key.slice(0, -1)}`, `Bearer ${key}x`, "Bearer wms_short_x"]) expect(extractKey(bad, null)).toBeNull();
    expect(extractKey(null, "nope")).toBeNull();
  });

  it("generates keys whose prefix is the first 12 characters (the lookup handle)", () => {
    const { key, keyPrefix } = generateApiKey();
    expect(key.startsWith(keyPrefix)).toBe(true);
    expect(keyPrefix).toHaveLength(12);
  });
});

describe("idempotency and cursors", () => {
  it("accepts reasonable keys only", () => {
    for (const ok of ["abcdef12", "order-2026-000123", "a:b.c_d-e1", "x".repeat(128)]) expect(KEY_SHAPE.test(ok), ok).toBe(true);
    for (const bad of ["short", "has space here", "x".repeat(129), "semi;colon;1", ""]) expect(KEY_SHAPE.test(bad), bad).toBe(false);
  });

  it("hashes method, path and body, so a changed request has a different fingerprint", () => {
    const a = hashRequest("POST", "/api/v1/orders", '{"a":1}');
    expect(a).toBe(hashRequest("POST", "/api/v1/orders", '{"a":1}'));
    expect(a).not.toBe(hashRequest("POST", "/api/v1/orders", '{"a":2}'));
    expect(a).not.toBe(hashRequest("POST", "/api/v1/skus", '{"a":1}'));
  });

  it("round-trips a cursor and rejects forged ones", () => {
    const at = new Date("2026-12-06T01:02:03.456Z");
    const id = "01a244a8-e160-77d7-a03b-5b190822bbbb";
    expect(decodeCursor(encodeCursor(at, id))).toEqual({ at, id });
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor("%%%")).toBeNull();
    expect(decodeCursor(Buffer.from("not-a-date|01a244a8-e160-77d7-a03b-5b190822bbbb").toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from(`${at.toISOString()}|'; DROP TABLE x;--`).toString("base64url"))).toBeNull();
  });
});

describe("catalogs", () => {
  it("are closed lists with working guards", () => {
    expect(isEventType("order.shipped")).toBe(true);
    expect(isEventType("order.invented")).toBe(false);
    expect(isEventType("constructor")).toBe(false);
    expect(isApiScope("orders:write")).toBe(true);
    expect(isApiScope("admin:everything")).toBe(false);
    expect(isApiScope("toString")).toBe(false);
    expect(EVENT_TYPES.length).toBeGreaterThan(15);
    expect(API_SCOPES).toContain("tracking:write");
  });

  it("never sends an event that carries costs through the wildcard: an endpoint must name it", () => {
    expect(subscribesTo(["*"], "order.shipped")).toBe(true);
    expect(subscribesTo(["*"], "replenishment.shipped")).toBe(false);
    expect(subscribesTo(["*", "replenishment.shipped"], "replenishment.shipped")).toBe(true);
    expect(subscribesTo(["order.shipped"], "replenishment.shipped")).toBe(false);
    expect(subscribesTo(["replenishment.shipped"], "order.shipped")).toBe(false);
    // The unit's journals go only to the systems that keep its books.
    expect(subscribesTo(["*"], "journal.created")).toBe(false);
    expect(subscribesTo(["*", "journal.created"], "journal.created")).toBe(true);
    expect(subscribesTo(["journal.created"], "journal.created")).toBe(true);
  });
});
