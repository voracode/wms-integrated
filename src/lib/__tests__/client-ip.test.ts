import { describe, expect, it } from "vitest";

import { clientIpFrom } from "../client-ip";

const headers = (init: Record<string, string>) => new Headers(init);

describe("clientIpFrom", () => {
  it("takes the entry our own proxy appended, not the one the client chose", () => {
    // The client sent "10.0.0.5"; the single trusted proxy appended the real peer address.
    expect(clientIpFrom(headers({ "x-forwarded-for": "10.0.0.5, 203.0.113.7" }), 1)).toBe("203.0.113.7");
  });

  it("counts trusted hops from the right when there are several proxies", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "6.6.6.6, 198.51.100.9, 10.1.1.1" }), 2)).toBe("198.51.100.9");
  });

  it("believes no forwarding header at all with 0 trusted hops", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7" }), 0)).toBeNull();
  });

  it("falls back to x-real-ip only when the list is shorter than the trusted depth", () => {
    expect(clientIpFrom(headers({ "x-real-ip": "203.0.113.8" }), 1)).toBe("203.0.113.8");
  });

  it("drops anything that is not an IP address (no header injection into audit rows)", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "<script>alert(1)</script>" }), 1)).toBeNull();
    expect(clientIpFrom(headers({ "x-forwarded-for": "203.0.113.7:8080" }), 1)).toBeNull();
    expect(clientIpFrom(headers({}), 1)).toBeNull();
  });

  it("accepts IPv6", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "2001:db8::1" }), 1)).toBe("2001:db8::1");
  });
});
