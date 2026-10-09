import { describe, expect, it } from "vitest";
import { createDestinationPolicy, ipv6Bytes, isPrivateAddress } from "./policy.js";

describe("destination policy", () => {
  it("refuses everything outside the public internet, in every spelling", () => {
    const refused = [
      // IPv4 ranges.
      "127.0.0.1",
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "169.254.1.1",
      "169.254.169.254", // the metadata server
      "172.16.0.9",
      "192.0.0.1",
      "192.0.2.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.1",
      "199.36.153.4", // restricted.googleapis.com
      "199.36.153.7",
      "199.36.153.8", // private.googleapis.com
      "199.36.153.11",
      "203.0.113.5",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      // IPv6 ranges, short and long form.
      "::",
      "::1",
      "0:0:0:0:0:0:0:0",
      "0:0:0:0:0:0:0:1",
      "fe80::1",
      "fe80::1%en0",
      "fd00::1",
      "fd00:ec2::254", // a metadata address on other clouds
      "fec0::1",
      "ff02::1",
      "2001:db8::1",
      "100::1",
      "64:ff9b:1::1",
      // IPv4 embedded in IPv6: mapped (dotted, hex, long form), compatible, NAT64, 6to4.
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "::ffff:192.168.0.1",
      "::ffff:a00:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::7f00:1",
      "64:ff9b::7f00:1",
      "64:ff9b::127.0.0.1",
      "64:ff9b::10.0.0.1",
      "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::",
      "2002:c0a8:101::1",
      "2002:a9fe:a9fe::",
      // Garbage is refused, never dialed.
      "not-an-ip",
      "1.2.3",
      "010.0.0.1",
      "",
    ];
    const allowed = [
      "93.184.216.34",
      "1.1.1.1",
      "198.17.0.1",
      "198.20.0.1",
      "192.0.3.1",
      "199.36.153.3",
      "199.36.153.12",
      "223.255.255.255",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "::ffff:93.184.216.34",
      "::ffff:5db8:d822",
      "64:ff9b::5db8:d822",
      "2002:5db8:d822::",
    ];
    for (const ip of refused) expect(isPrivateAddress(ip), `should refuse ${ip}`).toBe(true);
    for (const ip of allowed) expect(isPrivateAddress(ip), `should allow ${ip}`).toBe(false);
  });

  it("refuses the proxy's own address in every spelling", () => {
    const policy = createDestinationPolicy({ ports: new Set([443]), publicIp: "34.19.49.85" });
    for (const ip of [
      "34.19.49.85",
      "::ffff:34.19.49.85",
      "::ffff:2213:3155",
      "64:ff9b::2213:3155",
    ]) {
      expect(policy.allowsAddress(ip), ip).toBe(false);
    }
    expect(policy.allowsAddress("34.19.49.86")).toBe(true);
    expect(policy.allowsAddress("127.0.0.1")).toBe(false);
    const v6 = createDestinationPolicy({ ports: new Set([443]), publicIp: "2606:4700::1" });
    expect(v6.allowsAddress("2606:4700:0:0:0:0:0:1")).toBe(false);
    expect(v6.allowsAddress("2606:4700::2")).toBe(true);
  });

  it("allows only the listed ports, never port 0", () => {
    const policy = createDestinationPolicy({ ports: new Set([80, 443]), publicIp: null });
    expect(policy.allowsPort(80)).toBe(true);
    expect(policy.allowsPort(443)).toBe(true);
    for (const port of [0, 22, 25, 8443, 65_535]) expect(policy.allowsPort(port)).toBe(false);
    expect(createDestinationPolicy({ ports: new Set([0]), publicIp: null }).allowsPort(0)).toBe(
      false,
    );
  });

  it("reads IPv6 text into bytes and rejects what is not IPv6", () => {
    expect(ipv6Bytes("::1")?.toString("hex")).toBe("00000000000000000000000000000001");
    expect(ipv6Bytes("::ffff:1.2.3.4")?.toString("hex")).toBe("00000000000000000000ffff01020304");
    expect(ipv6Bytes("1.2.3.4")).toBeNull();
    expect(ipv6Bytes("1::2::3")).toBeNull();
  });
});
