import { describe, expect, it } from "vitest";
import {
  DEEP_LINK_SCHEME,
  DEFAULT_WEB_URL,
  deepLinkFromArgv,
  isAllowedUrl,
  isDeepLinkUrl,
  isSameOrigin,
  isSiteUrl,
  MAX_DEEP_LINK_LENGTH,
  MAX_SITE_URL_LENGTH,
  packagedPreviousWebUrl,
  packagedUpdateUrl,
  packagedWebUrl,
  protocolClientArgs,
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

  it("never opens or navigates to the app's own scheme", () => {
    expect(isAllowedUrl("hush://connections/wordpress?state=s")).toBe(false);
    expect(isAllowedUrl("HUSH://connections/wordpress")).toBe(false);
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
  it("reads an https hushPreviousWebUrl from a package.json, and nothing else", () => {
    expect(packagedPreviousWebUrl('{"hushPreviousWebUrl":"https://app.old.example"}')).toBe(
      "https://app.old.example/",
    );
    expect(
      packagedPreviousWebUrl('{"hushPreviousWebUrl":"http://app.old.example"}'),
    ).toBeUndefined();
    expect(packagedPreviousWebUrl('{"hushPreviousWebUrl":42}')).toBeUndefined();
    expect(packagedPreviousWebUrl('{"hushWebUrl":"https://app.example"}')).toBeUndefined();
    expect(packagedPreviousWebUrl("not json")).toBeUndefined();
  });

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

const HANDOFF = "hush://connections/wordpress?state=s&site_url=https%3A%2F%2Fblog.example";

describe("isDeepLinkUrl", () => {
  it("recognises the app's scheme and nothing else", () => {
    expect(DEEP_LINK_SCHEME).toBe("hush");
    expect(isDeepLinkUrl(HANDOFF)).toBe(true);
    expect(isDeepLinkUrl("hush://anything")).toBe(true);
    expect(isDeepLinkUrl("HUSH://connections/wordpress")).toBe(true);
    expect(isDeepLinkUrl("https://connections/wordpress")).toBe(false);
    expect(isDeepLinkUrl("hushx://connections/wordpress")).toBe(false);
    expect(isDeepLinkUrl("not a url")).toBe(false);
    expect(isDeepLinkUrl("")).toBe(false);
  });

  it("refuses a link longer than any handoff", () => {
    const long = `hush://connections/wordpress?state=${"a".repeat(MAX_DEEP_LINK_LENGTH)}`;
    expect(isDeepLinkUrl(long)).toBe(false);
    expect(isDeepLinkUrl(long.slice(0, MAX_DEEP_LINK_LENGTH))).toBe(true);
  });
});

describe("deepLinkFromArgv", () => {
  it("picks the one deep link out of a launch's arguments", () => {
    expect(deepLinkFromArgv(["/Applications/Hush.app/Contents/MacOS/Hush", HANDOFF])).toBe(HANDOFF);
    expect(deepLinkFromArgv(["electron", ".", HANDOFF])).toBe(HANDOFF);
    expect(deepLinkFromArgv(["electron", "."])).toBeNull();
    expect(deepLinkFromArgv([])).toBeNull();
    expect(deepLinkFromArgv(["electron", "https://blog.example/?x=hush://a"])).toBeNull();
  });

  it("refuses a launch with more than one link", () => {
    expect(deepLinkFromArgv(["electron", HANDOFF, "hush://connections/other"])).toBeNull();
  });
});

describe("protocolClientArgs", () => {
  const resolve = (entry: string) => `/abs/${entry}`;

  it("registers a packaged build by its bundle", () => {
    expect(
      protocolClientArgs(false, "/Applications/Hush.app/Contents/MacOS/Hush", [], resolve),
    ).toEqual(["hush"]);
  });

  it("names the Electron binary and the app entry for a development run", () => {
    expect(
      protocolClientArgs(true, "/node_modules/electron/dist/electron", ["electron", "."], resolve),
    ).toEqual(["hush", "/node_modules/electron/dist/electron", ["/abs/."]]);
  });

  it("registers nothing for a development run without an entry", () => {
    expect(
      protocolClientArgs(true, "/node_modules/electron/dist/electron", ["electron"], resolve),
    ).toBeNull();
  });
});

describe("isSiteUrl", () => {
  it("accepts an https site with a host", () => {
    expect(isSiteUrl("https://blog.example")).toBe(true);
    expect(isSiteUrl("https://blog.example/wp")).toBe(true);
    expect(isSiteUrl("https://blog.example:8443/")).toBe(true);
    expect(isSiteUrl("https://127.0.0.1")).toBe(true);
  });

  it("refuses http, other schemes, credentials and junk", () => {
    expect(isSiteUrl("http://blog.example")).toBe(false);
    expect(isSiteUrl("http://localhost:8080")).toBe(false);
    expect(isSiteUrl("https://user:pw@blog.example")).toBe(false);
    expect(isSiteUrl("https://user@blog.example")).toBe(false);
    expect(isSiteUrl("hush://connections/wordpress")).toBe(false);
    expect(isSiteUrl("javascript:alert(1)")).toBe(false);
    expect(isSiteUrl("blog.example")).toBe(false);
    expect(isSiteUrl("")).toBe(false);
  });

  it("refuses a URL longer than the API takes", () => {
    const base = "https://blog.example/";
    expect(isSiteUrl(base + "a".repeat(MAX_SITE_URL_LENGTH - base.length))).toBe(true);
    expect(isSiteUrl(base + "a".repeat(MAX_SITE_URL_LENGTH - base.length + 1))).toBe(false);
  });
});
