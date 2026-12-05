import { isIP } from "node:net";

/**
 * Client address for audit rows. `X-Forwarded-For` is a list that each proxy APPENDS to, and
 * everything left of what our own proxies added is whatever the client chose to send. So the
 * trusted entry is the one `TRUSTED_PROXY_HOPS` from the right (default 1: one reverse proxy
 * in front of the app); anything that is not a valid IP address is dropped.
 * With 0 hops no forwarding header is believed and the address is recorded as unknown.
 */
export function clientIpFrom(headers: Headers, trustedHops: number = trustedProxyHops()): string | null {
  if (trustedHops < 1) return null;

  const list = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const candidate = list.length >= trustedHops ? list[list.length - trustedHops] : headers.get("x-real-ip")?.trim();
  return candidate && isIP(candidate) ? candidate : null;
}

function trustedProxyHops(): number {
  const parsed = Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 1;
}
