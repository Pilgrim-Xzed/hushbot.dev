import { describe, expect, it } from "vitest";
import {
  DEFAULT_WEB_URL,
  isAllowedUrl,
  isSameOrigin,
  packagedUpdateUrl,
  packagedWebUrl,
  resolveWebUrl,
} from "./url-policy.js";

describe("isAllowedUrl", () => {
  it("allows http on loopback hosts", () => {
    expect(isAllowedUrl("http://127.0.0.1:5175")).toBe(true);
    expect(isAllowedUrl("http://localhost:5175/path")).toBe(true);
    expect(isAllowedUrl("http://[::1]:5175")).toBe(true);
  });

  it("rejects http on remote hosts", () => {
    expect(isAllowedUrl("http://example.com")).toBe(false);
    expect(isAllowedUrl("http://10.0.0.5:5175")).toBe(false);
    expect(isAllowedUrl("http://localhost.evil.com")).toBe(false);
  });

  it("allows https anywhere", () => {
    expect(isAllowedUrl("https://example.com")).toBe(true);
    expect(isAllowedUrl("https://127.0.0.1")).toBe(true);
  });

  it("rejects other schemes and non-URLs", () => {
    expect(isAllowedUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedUrl("data:text/html,hi")).toBe(false);
    expect(isAllowedUrl("not a url")).toBe(false);
    expect(isAllowedUrl("")).toBe(false);
  });
});

describe("isSameOrigin", () => {
  it("matches scheme, host, and port", () => {
    expect(isSameOrigin("http://127.0.0.1:5175/bots", DEFAULT_WEB_URL)).toBe(true);
    expect(isSameOrigin("http://127.0.0.1:3102", DEFAULT_WEB_URL)).toBe(false);
    expect(isSameOrigin("https://127.0.0.1:5175", DEFAULT_WEB_URL)).toBe(false);
    expect(isSameOrigin("not a url", DEFAULT_WEB_URL)).toBe(false);
  });
});

describe("resolveWebUrl", () => {
  it("defaults when unset or blank", () => {
    expect(resolveWebUrl(undefined)).toBe(DEFAULT_WEB_URL);
    expect(resolveWebUrl("   ")).toBe(DEFAULT_WEB_URL);
  });

  it("keeps values that pass the policy", () => {
    expect(resolveWebUrl("https://hush.example")).toBe("https://hush.example");
    expect(resolveWebUrl("http://localhost:5175")).toBe("http://localhost:5175");
  });

  it("falls back on values that fail the policy", () => {
    expect(resolveWebUrl("http://example.com")).toBe(DEFAULT_WEB_URL);
    expect(resolveWebUrl("file:///index.html")).toBe(DEFAULT_WEB_URL);
  });

  it("uses a packaged build's address unless HUSH_WEB_URL overrides it", () => {
    expect(resolveWebUrl(undefined, "https://app.example")).toBe("https://app.example");
    expect(resolveWebUrl("  ", "https://app.example")).toBe("https://app.example");
    expect(resolveWebUrl("http://localhost:5175", "https://app.example")).toBe(
      "http://localhost:5175",
    );
    expect(resolveWebUrl(undefined, "http://app.example")).toBe(DEFAULT_WEB_URL);
  });
});

describe("packagedWebUrl", () => {
  it("reads hushWebUrl from a package.json, and nothing else", () => {
    expect(packagedWebUrl('{"hushWebUrl":"https://app.example"}')).toBe("https://app.example");
    expect(packagedWebUrl('{"name":"@hush/desktop"}')).toBeUndefined();
    expect(packagedWebUrl('{"hushWebUrl":42}')).toBeUndefined();
    expect(packagedWebUrl("not json")).toBeUndefined();
  });
});

describe("packagedUpdateUrl", () => {
  it("reads an https hushUpdateUrl from a package.json, and nothing else", () => {
    expect(packagedUpdateUrl('{"hushUpdateUrl":"https://app.example/desktop/updates"}')).toBe(
      "https://app.example/desktop/updates",
    );
    expect(
      packagedUpdateUrl('{"hushUpdateUrl":"http://app.example/desktop/updates"}'),
    ).toBeUndefined();
    expect(packagedUpdateUrl('{"hushUpdateUrl":"file:///feed"}')).toBeUndefined();
    expect(packagedUpdateUrl('{"hushUpdateUrl":"not a url"}')).toBeUndefined();
    expect(packagedUpdateUrl('{"hushUpdateUrl":42}')).toBeUndefined();
    expect(packagedUpdateUrl('{"hushWebUrl":"https://app.example"}')).toBeUndefined();
    expect(packagedUpdateUrl("not json")).toBeUndefined();
  });
});
