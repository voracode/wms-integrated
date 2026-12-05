import { isIP } from "node:net";

/**
 * Outbound webhooks send HTTP requests to addresses an administrator typed in. Without a guard that is a way to
 * make the server call things only it can reach (cloud metadata at 169.254.169.254, the database, Redis, admin
 * panels). Two layers:
 *
 *   1. `validateWebhookUrl` — when the endpoint is saved: https only (http only for loopback in development), no
 *      credentials in the URL, no literal private IP.
 *   2. `isPrivateAddress` — when the request is made: every address the host name RESOLVES to is checked at connect
 *      time (see delivery-http.ts), so a name that points at a private address — or changes to one later (DNS
 *      rebinding) — is refused as well.
 */

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split(".").map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  if (parts.length !== 4 || parts.some((p) => !(p >= 0 && p <= 255))) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

const IPV4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4], ["192.88.99.0", 24], ["168.63.129.16", 32],
];

function isPrivateIpv4(ip: string): boolean {
  const value = ipv4ToNumber(ip);
  if (value === null) return true; // unparseable: refuse
  return IPV4_BLOCKS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) >>> 0 === (ipv4ToNumber(base)! & mask) >>> 0;
  });
}

/** Expand an IPv6 text address into 8 groups of 16 bits (null when it is not valid). */
function expandIpv6(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // A trailing dotted IPv4 (::ffff:1.2.3.4) counts for two groups.
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (dotted) {
    const v4 = ipv4ToNumber(dotted[1]!);
    if (v4 === null) return null;
    text = `${text.slice(0, dotted.index)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...head, ...(halves.length === 2 ? Array(missing).fill("0") : []), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => Number.parseInt(g, 16));
}

function isPrivateIpv6(ip: string): boolean {
  const g = expandIpv6(ip);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge by the embedded IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPrivateIpv4(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`);
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0064 && g[1] === 0xff9b) return true; // NAT64: can reach IPv4 private space
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo: tunnels IPv4
  if (g[0] === 0x2002) return isPrivateIpv4(`${g[1]! >> 8}.${g[1]! & 255}.${g[2]! >> 8}.${g[2]! & 255}`); // 6to4: the embedded IPv4 address
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return isPrivateIpv4(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`); // SIIT
  return false;
}

/** True when the address is not a public, routable one (loopback, private, link-local, multicast, reserved…). */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address.startsWith("[") ? address.slice(1, -1) : address);
  const bare = address.startsWith("[") ? address.slice(1, -1) : address;
  if (kind === 4) return isPrivateIpv4(bare);
  if (kind === 6) return isPrivateIpv6(bare);
  return true;
}

export interface UrlRules {
  /** Development / tests: allow plain http and private addresses. Never true in production. */
  allowPrivateNetworks: boolean;
}

export type UrlProblem = "urlInvalid" | "urlNotHttps" | "urlCredentials" | "urlPrivate" | "urlTooLong";

/** Check an endpoint URL when it is saved. Returns the parsed URL, or the reason it was refused. */
export function validateWebhookUrl(raw: string, rules: UrlRules): { ok: true; url: URL } | { ok: false; problem: UrlProblem } {
  const text = raw.trim();
  if (text.length > 2048) return { ok: false, problem: "urlTooLong" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, problem: "urlInvalid" };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && rules.allowPrivateNetworks)) return { ok: false, problem: url.protocol === "http:" ? "urlNotHttps" : "urlInvalid" };
  if (url.username || url.password) return { ok: false, problem: "urlCredentials" };
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (!host) return { ok: false, problem: "urlInvalid" };
  if (!rules.allowPrivateNetworks) {
    if (isIP(host) !== 0 && isPrivateAddress(host)) return { ok: false, problem: "urlPrivate" };
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { ok: false, problem: "urlPrivate" };
  }
  return { ok: true, url };
}
