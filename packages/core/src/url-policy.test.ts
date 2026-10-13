import { describe, expect, it } from "vitest";
import { isAllowedUrl, isPublicAddress, parseAllowedUrl, urlHost } from "./url-policy.js";

describe("isPublicAddress", () => {
  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "1.1.1.1",
    "172.15.255.255",
    "172.32.0.1",
    "100.63.255.255",
    "100.128.0.1",
    "192.169.0.1",
    "198.17.255.255",
    "223.255.255.255",
    "2606:4700:4700::1111",
    "2a00:1450:4001:81a::200e",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:0808:0808::",
  ])("accepts public %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "169.254.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "::0.0.0.0",
    "64:ff9b::7f00:1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:c0a8:101::",
    "100::1",
    "2001:db8::1",
    "fc00::1",
    "fd12:3456::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "not-an-ip",
    "1.2.3",
    "1.2.3.4.5",
    "",
  ])("refuses %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("parseAllowedUrl", () => {
  it.each([
    "https://example.com/",
    "http://example.com/path?q=1",
    "https://example.com:443/",
    "http://example.com:80/",
    "http://example.com:443/",
    "https://example.com:80/",
    "https://sub.example.co.uk/a/b",
    "https://93.184.216.34/",
    "https://[2606:4700:4700::1111]/",
    "https://xn--bcher-kva.example/",
  ])("allows %s", (url) => {
    expect(isAllowedUrl(url)).toBe(true);
    expect(parseAllowedUrl(url)).toBeInstanceOf(URL);
  });

  it.each([
    "ftp://example.com/",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "gopher://example.com/",
    "https://user:pass@example.com/",
    "https://user@example.com/",
    "https://example.com:8080/",
    "https://example.com:0/",
    "http://localhost/",
    "http://LOCALHOST:80/",
    "http://api.localhost/",
    "http://printer.local/",
    "http://metadata.internal/",
    "http://router.home.arpa/",
    "http://intranet/",
    "http://example.com./",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://017700000001/",
    "http://0/",
    "http://192.168.0.1:80/",
    "not a url",
    "",
    `https://example.com/${"a".repeat(2100)}`,
  ])("refuses %s", (url) => {
    expect(isAllowedUrl(url)).toBe(false);
    expect(parseAllowedUrl(url)).toBeNull();
  });

  it("strips brackets from IPv6 hosts", () => {
    expect(urlHost(new URL("https://[2606:4700:4700::1111]/"))).toBe("2606:4700:4700::1111");
    expect(urlHost(new URL("https://Example.COM/"))).toBe("example.com");
  });
});
