import { isIPv4, isIPv6 } from "node:net";

/**
 * Where a bot's measuring fetches may go: the public internet, over plain
 * http(s) on the default ports, never an address inside the host's own
 * network. Pure policy; the adapter resolves names and asks these questions
 * about every address it is about to connect to.
 */
export const FETCH_URL_MAX_LENGTH = 2048;
const ALLOWED_PORTS: ReadonlySet<string> = new Set(["", "80", "443"]);
/** Names that mean "this machine" or "the local network" whatever a resolver says. */
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".onion"] as const;

type Range = readonly [prefix: readonly number[], bits: number];

/** IPv4 blocks that are never a public destination (RFC 6890 and friends). */
const IPV4_PRIVATE: readonly Range[] = [
  [[0], 8], // "this" network
  [[10], 8],
  [[100, 64], 10], // carrier-grade NAT
  [[127], 8],
  [[169, 254], 16], // link-local, cloud metadata
  [[172, 16], 12],
  [[192, 0, 0], 24],
  [[192, 0, 2], 24], // TEST-NET-1
  [[192, 88, 99], 24], // 6to4 relay anycast
  [[192, 168], 16],
  [[198, 18], 15], // benchmarking
  [[198, 51, 100], 24], // TEST-NET-2
  [[203, 0, 113], 24], // TEST-NET-3
  [[224], 4], // multicast
  [[240], 4], // reserved, broadcast
];

function inRange(bytes: readonly number[], [prefix, bits]: Range): boolean {
  let remaining = bits;
  for (let i = 0; remaining > 0; i += 1) {
    const take = Math.min(8, remaining);
    const mask = (0xff << (8 - take)) & 0xff;
    if (((bytes[i] ?? 0) & mask) !== ((prefix[i] ?? 0) & mask)) return false;
    remaining -= take;
  }
  return true;
}

function ipv4Bytes(ip: string): number[] | null {
  if (!isIPv4(ip)) return null;
  return ip.split(".").map(Number);
}

/** The eight 16-bit groups of an IPv6 literal, with `::` and an embedded IPv4 tail expanded. */
function ipv6Groups(ip: string): number[] | null {
  if (!isIPv6(ip)) return null;
  let text = ip;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const bytes = ipv4Bytes(tail);
    if (!bytes) return null;
    const [a = 0, b = 0, c = 0, d = 0] = bytes;
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array.from({ length: fill }, () => "0"), ...rest];
  if (groups.length !== 8) return null;
  const parsed = groups.map((group) => Number.parseInt(group, 16));
  return parsed.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff)
    ? parsed
    : null;
}

function ipv4FromGroups(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/**
 * Whether an IP literal is a public internet address: not loopback, private,
 * carrier-grade NAT, link-local (cloud metadata lives there), multicast,
 * documentation, unspecified or reserved. IPv6 addresses that embed an IPv4
 * one (mapped, NAT64, 6to4) are judged by the address they embed.
 */
export function isPublicAddress(ip: string): boolean {
  const literal = ip.trim().replace(/^\[|\]$/g, "");
  // A zone id names a local interface: nothing public is reached through one.
  if (literal.includes("%")) return false;
  const v4 = ipv4Bytes(literal);
  if (v4) return !IPV4_PRIVATE.some((range) => inRange(v4, range));
  const groups = ipv6Groups(literal);
  if (!groups) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, , , g6 = 0, g7 = 0] = groups;
  // ::ffff:a.b.c.d (IPv4-mapped) and 64:ff9b::a.b.c.d (NAT64).
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
    if (groups[5] === 0xffff) return isPublicAddress(ipv4FromGroups(g6, g7).join("."));
    // :: and ::1 and the rest of ::/96 (IPv4-compatible, deprecated).
    return false;
  }
  if (g0 === 0x64 && g1 === 0xff9b) {
    if (g2 !== 0 || g3 !== 0) return false; // 64:ff9b:1::/48 is local-use NAT64
    return isPublicAddress(ipv4FromGroups(g6, g7).join("."));
  }
  if (g0 === 0x2002) return isPublicAddress(ipv4FromGroups(g1, g2).join(".")); // 6to4
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // 100::/64 discard
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // documentation
  if ((g0 & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  return true;
}

/** The bare host of a URL: IPv6 literals lose their brackets. */
export function urlHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/**
 * The URL when it may be fetched, else null: http(s) only, the default
 * ports only, no credentials, and a host that is either a public IP literal
 * or a dotted DNS name outside the local-only suffixes. What the name
 * resolves to is the adapter's check, address by address.
 */
export function parseAllowedUrl(url: string): URL | null {
  if (url.length > FETCH_URL_MAX_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (!ALLOWED_PORTS.has(parsed.port)) return null;
  const host = urlHost(parsed);
  if (!host) return null;
  if (isIPv4(host) || isIPv6(host)) return isPublicAddress(host) ? parsed : null;
  if (host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
  // A name the public DNS can answer has a dot; a bare label is a local one.
  if (!host.includes(".") || !/^[a-z0-9.-]+$/.test(host) || host.endsWith(".")) return null;
  return parsed;
}

export function isAllowedUrl(url: string): boolean {
  return parseAllowedUrl(url) !== null;
}
