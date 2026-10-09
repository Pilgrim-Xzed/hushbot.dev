import { BlockList, isIPv4, isIPv6 } from "node:net";

/**
 * Where a bot's browser may go through the egress proxy. The proxy sits on a
 * hush VM inside a hush VPC, so a destination that resolves to anything but
 * the public internet is refused (SOCKS5 reply 0x02): loopback, private,
 * link-local (the metadata server), CGNAT, documentation, benchmark,
 * multicast and unspecified ranges, Google's private API addresses, and the
 * proxy's own public address.
 *
 * Every address is canonicalised to bytes before the check, so the textual
 * form cannot route around it: "0:0:0:0:0:0:0:1", "::ffff:7f00:1" and
 * "::ffff:127.0.0.1" are all loopback. IPv6 forms that embed an IPv4 address
 * (IPv4-mapped ::ffff:/96, IPv4-compatible ::/96, NAT64 64:ff9b::/96, 6to4
 * 2002::/16) are unwrapped and the embedded address is checked against the
 * IPv4 rules as well as the whole address against the IPv6 rules.
 */
export interface DestinationPolicy {
  /** Whether the proxy may dial this port. */
  allowsPort(port: number): boolean;
  /** Whether the proxy may dial this address, an IP literal; anything unparseable is refused. */
  allowsAddress(ip: string): boolean;
}

export interface DestinationPolicyOptions {
  ports: ReadonlySet<number>;
  /** The proxy's own public address, so a bot cannot loop back into it. */
  publicIp: string | null;
}

const V4_REFUSED: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including the metadata server
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["199.36.153.4", 30], // restricted.googleapis.com, reachable through private Google access
  ["199.36.153.8", 30], // private.googleapis.com, likewise
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 3], // multicast, reserved, broadcast (224/4 and 240/4)
];

const V6_REFUSED: readonly (readonly [string, number])[] = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard-only
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated, still routable on old gear)
  ["ff00::", 8], // multicast
];

/** The 16 bytes of an IPv6 address in any textual form, or null. */
export function ipv6Bytes(ip: string): Buffer | null {
  const zone = ip.indexOf("%");
  const text = zone >= 0 ? ip.slice(0, zone) : ip;
  if (!isIPv6(text)) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): number[] =>
    part === ""
      ? []
      : part.split(":").flatMap((group) => {
          if (!group.includes(".")) return [Number.parseInt(group, 16)];
          const [a = 0, b = 0, c = 0, d = 0] = group.split(".").map(Number);
          return [(a << 8) | b, (c << 8) | d];
        });
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const out = Buffer.alloc(16);
  [...head, ...new Array<number>(missing).fill(0), ...tail].forEach((group, i) => {
    out.writeUInt16BE(group, i * 2);
  });
  return out;
}

const isZero = (bytes: Buffer): boolean => bytes.every((byte) => byte === 0);

/** The IPv4 address embedded in a transition-form IPv6 address, or null. */
export function embeddedIPv4(bytes: Buffer): Buffer | null {
  // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (IPv4-compatible, deprecated).
  if (
    isZero(bytes.subarray(0, 10)) &&
    ((bytes[10] === 0xff && bytes[11] === 0xff) || (bytes[10] === 0 && bytes[11] === 0))
  ) {
    return bytes.subarray(12, 16);
  }
  // 64:ff9b::a.b.c.d (NAT64 well-known prefix, RFC 6052).
  if (
    bytes[0] === 0 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    isZero(bytes.subarray(4, 12))
  ) {
    return bytes.subarray(12, 16);
  }
  // 2002:AABB:CCDD::/48 (6to4, RFC 3056).
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return bytes.subarray(2, 6);
  return null;
}

/** Dotted IPv4 for 4 bytes, or uncompressed IPv6 for 16. */
export function addressText(bytes: Buffer): string {
  if (bytes.length === 4) return Array.from(bytes).join(".");
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
  return groups.join(":");
}

interface Refusals {
  v4: BlockList;
  v6: BlockList;
}

function refusals(publicIp: string | null): Refusals {
  const v4 = new BlockList();
  for (const [net, prefix] of V4_REFUSED) v4.addSubnet(net, prefix, "ipv4");
  const v6 = new BlockList();
  for (const [net, prefix] of V6_REFUSED) v6.addSubnet(net, prefix, "ipv6");
  if (publicIp !== null) {
    if (isIPv4(publicIp)) v4.addAddress(publicIp, "ipv4");
    else {
      const bytes = ipv6Bytes(publicIp);
      if (bytes) v6.addAddress(addressText(bytes), "ipv6");
    }
  }
  return { v4, v6 };
}

function refused(ip: string, lists: Refusals): boolean {
  if (isIPv4(ip)) return lists.v4.check(ip, "ipv4");
  const bytes = ipv6Bytes(ip);
  if (!bytes) return true;
  const inner = embeddedIPv4(bytes);
  if (inner && lists.v4.check(addressText(inner), "ipv4")) return true;
  return lists.v6.check(addressText(bytes), "ipv6");
}

const FIXED = refusals(null);

/** Whether `ip` is outside the public internet. Unparseable input counts as private. */
export function isPrivateAddress(ip: string): boolean {
  return refused(ip, FIXED);
}

export function createDestinationPolicy(options: DestinationPolicyOptions): DestinationPolicy {
  const lists = refusals(options.publicIp);
  return {
    allowsPort: (port) => port !== 0 && options.ports.has(port),
    allowsAddress: (ip) => !refused(ip, lists),
  };
}
