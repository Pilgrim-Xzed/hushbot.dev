import { describe, expect, it } from "vitest";
import { normalizeProductUrl, PRODUCT_URL_MAX_LENGTH, productSiteHost } from "./product-url.js";

describe("normalizeProductUrl", () => {
  it("normalizes a bare domain or public product path", () => {
    expect(normalizeProductUrl("  Product.Example.com  ")).toBe("https://product.example.com/");
    expect(normalizeProductUrl("acme.example")).toBe("https://acme.example/");
    expect(normalizeProductUrl("https://example.com/product/start")).toBe(
      "https://example.com/product/start",
    );
    expect(normalizeProductUrl("http://example.com")).toBe("http://example.com/");
  });

  it("drops a tracking query and a fragment instead of refusing the site", () => {
    expect(normalizeProductUrl("https://acme.example/?utm_source=x")).toBe("https://acme.example/");
    expect(normalizeProductUrl("https://example.com/?token=secret")).toBe("https://example.com/");
    expect(normalizeProductUrl("https://example.com/#token")).toBe("https://example.com/");
    expect(normalizeProductUrl("example.com/pricing?ref=newsletter#plans")).toBe(
      "https://example.com/pricing",
    );
  });

  it("lowercases and trims a trailing dot from the host, keeping the path as given", () => {
    expect(normalizeProductUrl("https://Example.COM./Pricing")).toBe("https://example.com/Pricing");
  });

  it("cleans what the URL parser can settle: a default port, a missing scheme, a dot segment", () => {
    expect(normalizeProductUrl("https://example.com:443/")).toBe("https://example.com/");
    expect(normalizeProductUrl("http://example.com:80/")).toBe("http://example.com/");
    expect(normalizeProductUrl("//acme.example")).toBe("https://acme.example/");
    expect(normalizeProductUrl("https://acme.example/.")).toBe("https://acme.example/");
    expect(normalizeProductUrl("https://example.com/path?")).toBe("https://example.com/path");
  });

  it("keeps an internationalized host, as the parser encodes it", () => {
    expect(normalizeProductUrl("https://пример.рф/")).toBe("https://xn--e1afmkfd.xn--p1ai/");
    expect(normalizeProductUrl("https://e.com/")).toBe("https://e.com/");
  });

  it.each([
    "acme.example,",
    "acme.example)",
    "(acme.example)",
    "acme.example!",
    "https://acme.example;/",
    "https://example..com",
    "https://.example.com",
    "https://-example.com",
    "https://example-.com",
    "https://ex_ample.com",
    "https://example.c0m",
    "https://example.1com",
    "https://a.b",
    `https://${"a".repeat(64)}.com`,
    `https://${`${"a".repeat(63)}.`.repeat(4)}com`,
  ])("refuses a host that is not a host name, rather than storing it: %s", (input) => {
    expect(normalizeProductUrl(input)).toBeNull();
  });

  it("refuses words around an address, which the parser would fold into it", () => {
    for (const text of [
      "acme.example/ a CRM for sales teams",
      "acme.example\ncrm",
      "acme.example\tcrm",
      "our site is acme.example",
      "https://acme.example/about us",
    ]) {
      expect(normalizeProductUrl(text)).toBeNull();
    }
    // Spaces around it are only trimmed.
    expect(normalizeProductUrl("  acme.example  ")).toBe("https://acme.example/");
  });

  it("refuses names the server never fetches: Tor and the home network's zone", () => {
    expect(normalizeProductUrl("example.onion")).toBeNull();
    expect(normalizeProductUrl("printer.home.arpa")).toBeNull();
    expect(normalizeProductUrl("arpa-onion.com")).toBe("https://arpa-onion.com/");
  });

  it("returns what it stores: normalizing twice changes nothing", () => {
    for (const input of [
      "acme.example",
      "https://example.com/a%20b?x=1",
      "https://bücher.example/x",
    ]) {
      const once = normalizeProductUrl(input)!;
      expect(once).not.toBeNull();
      expect(normalizeProductUrl(once)).toBe(once);
    }
  });

  it("bounds the address", () => {
    const path = `https://example.com/${"a".repeat(PRODUCT_URL_MAX_LENGTH - 20)}`;
    expect(normalizeProductUrl(path)).toBe(path);
    expect(normalizeProductUrl(`${path}${"a".repeat(21)}`)).toBeNull();
    // A bare host just under the bound grows past it once the scheme is added.
    expect(normalizeProductUrl(`${"a".repeat(PRODUCT_URL_MAX_LENGTH - 4)}.com`)).toBeNull();
  });

  it.each([
    "",
    "   ",
    "not a website",
    "javascript:alert(1)",
    "file:///tmp/site",
    "ftp://example.com",
    "https://user:secret@example.com",
    "https://user@example.com",
    "http://localhost",
    "http://localhost.",
    "https://admin.internal./",
    "https://device.local./",
    "https://home.lan",
    "https://box.home",
    "https://app.test",
    "http://127.0.0.1",
    "http://2130706433",
    "http://[::1]",
    "https://site.internal",
    "https://site.local",
    "https://example.com:8443",
    "https://nodots",
  ])("rejects non-public or credential-bearing input: %s", (input) => {
    expect(normalizeProductUrl(input)).toBeNull();
  });
});

describe("productSiteHost", () => {
  it("names the site by its host, with the path only when there is one", () => {
    expect(productSiteHost("https://acme.example/")).toBe("acme.example");
    expect(productSiteHost("http://acme.example/")).toBe("acme.example");
    expect(productSiteHost("https://example.com/product/start")).toBe("example.com/product/start");
    expect(productSiteHost("https://example.com/docs/")).toBe("example.com/docs/");
  });

  it("never shows a query or fragment, even on an address that kept one", () => {
    expect(productSiteHost("https://example.com/?utm_source=x#top")).toBe("example.com");
  });

  it("shows text that is not an address as given", () => {
    expect(productSiteHost(" not a url ")).toBe("not a url");
  });
});
