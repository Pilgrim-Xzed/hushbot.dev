import { describe, expect, it } from "vitest";
import {
  APPEARANCE_FILE,
  bundleHeaders,
  bundlePath,
  cacheControlFor,
  classifyRendererRequest,
  contentTypeFor,
  INDEX_CSP,
  INDEX_FILE,
  rendererBundled,
} from "./renderer-policy.js";

const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

describe("bundlePath", () => {
  it("rebuilds a clean relative path from validated segments", () => {
    expect(bundlePath("/assets/brand/app-icon.svg")).toBe("assets/brand/app-icon.svg");
    expect(bundlePath("/assets/fonts/Inter%20Variable.woff2")).toBe(
      "assets/fonts/Inter Variable.woff2",
    );
    expect(bundlePath("/index.html")).toBe("index.html");
  });

  it("rejects every segment that could leave the bundle", () => {
    for (const pathname of [
      "/",
      "/assets/",
      "/assets//x.png",
      "/assets/../main.js",
      "/assets/./x.png",
      "/assets/%2e%2e/main.js",
      "/assets/..%2Fmain.js",
      "/assets/a%5Cb.png",
      "/assets/a%00.png",
      "/assets/%E0%A4%A",
    ]) {
      expect(bundlePath(pathname), pathname).toBeNull();
    }
  });
});

describe("classifyRendererRequest", () => {
  it("serves the page, the appearance script and assets from the bundle", () => {
    expect(classifyRendererRequest("GET", "/", HTML)).toEqual({ kind: "bundle", file: INDEX_FILE });
    expect(classifyRendererRequest("GET", "/", null)).toEqual({ kind: "bundle", file: INDEX_FILE });
    expect(classifyRendererRequest("HEAD", "/index.html", null)).toEqual({
      kind: "bundle",
      file: INDEX_FILE,
    });
    expect(classifyRendererRequest("GET", "/hush-appearance.js", null)).toEqual({
      kind: "bundle",
      file: APPEARANCE_FILE,
    });
    expect(classifyRendererRequest("GET", "/assets/index-BvCcdkmS.js", null)).toEqual({
      kind: "bundle",
      file: "assets/index-BvCcdkmS.js",
    });
    expect(classifyRendererRequest("GET", "/assets/fonts/InterVariable.woff2", null)).toEqual({
      kind: "bundle",
      file: "assets/fonts/InterVariable.woff2",
    });
  });

  it("answers any other navigation with the page, since the app routes by fragment", () => {
    expect(classifyRendererRequest("GET", "/bots", HTML)).toEqual({
      kind: "bundle",
      file: INDEX_FILE,
    });
    expect(classifyRendererRequest("GET", "/deep/link", "text/html")).toEqual({
      kind: "bundle",
      file: INDEX_FILE,
    });
  });

  it("passes every API request through, whatever its path", () => {
    expect(classifyRendererRequest("POST", "/rpc/chat.send", "*/*")).toEqual({ kind: "pass" });
    expect(classifyRendererRequest("POST", "/", HTML)).toEqual({ kind: "pass" });
    expect(classifyRendererRequest("GET", "/rpc/events.subscribe", "text/event-stream")).toEqual({
      kind: "pass",
    });
    expect(classifyRendererRequest("GET", "/computers/bot-1/stream", "*/*")).toEqual({
      kind: "pass",
    });
    expect(classifyRendererRequest("GET", "/chat-images/abc", "image/*")).toEqual({ kind: "pass" });
    expect(classifyRendererRequest("GET", "/healthz", null)).toEqual({ kind: "pass" });
    expect(classifyRendererRequest("OPTIONS", "/assets/x.png", null)).toEqual({ kind: "pass" });
  });

  it("answers 404 for an unknown or unsafe asset path instead of the page or the API", () => {
    expect(classifyRendererRequest("GET", "/assets/../main.js", HTML)).toEqual({ kind: "missing" });
    expect(classifyRendererRequest("GET", "/assets/a%5Cb.png", null)).toEqual({ kind: "missing" });
    expect(classifyRendererRequest("GET", "/assets/", null)).toEqual({ kind: "missing" });
    expect(classifyRendererRequest("GET", "/assets", HTML)).toEqual({ kind: "missing" });
  });
});

describe("content types and caching", () => {
  it("names the types the bundle ships", () => {
    expect(contentTypeFor("index.html")).toBe("text/html; charset=utf-8");
    expect(contentTypeFor("hush-appearance.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeFor("assets/index-Cq1mWrtf.css")).toBe("text/css; charset=utf-8");
    expect(contentTypeFor("assets/brand/app-icon.svg")).toBe("image/svg+xml");
    expect(contentTypeFor("assets/hush.PNG")).toBe("image/png");
    expect(contentTypeFor("assets/fonts/InterVariable.woff2")).toBe("font/woff2");
    expect(contentTypeFor("assets/site/notes.json")).toBe("application/json; charset=utf-8");
    expect(contentTypeFor("assets/hush-working.gif")).toBe("image/gif");
    expect(contentTypeFor("assets/photo.jpg")).toBe("image/jpeg");
    expect(contentTypeFor("assets/unknown.bin")).toBe("application/octet-stream");
    expect(contentTypeFor("assets/noext")).toBe("application/octet-stream");
  });

  it("caches hashed bundles forever, other assets an hour, the page never", () => {
    expect(cacheControlFor("assets/index-BvCcdkmS.js")).toBe("public, max-age=31536000, immutable");
    expect(cacheControlFor("assets/index-Cq1mWrtf.css")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlFor("assets/brand/app-icon.svg")).toBe("public, max-age=3600");
    expect(cacheControlFor("index.html")).toBe("no-cache");
    expect(cacheControlFor("hush-appearance.js")).toBe("no-cache");
  });

  it("adds the CSP to the page only", () => {
    const page = bundleHeaders("index.html", 512);
    expect(page["content-security-policy"]).toBe(INDEX_CSP);
    expect(page["content-length"]).toBe("512");
    expect(page["x-content-type-options"]).toBe("nosniff");
    expect(bundleHeaders("assets/x.png", 1)["content-security-policy"]).toBeUndefined();
    expect(INDEX_CSP).toContain("script-src 'self'");
    expect(INDEX_CSP).toContain("connect-src 'self'");
    expect(INDEX_CSP).not.toContain("unsafe-eval");
    expect(INDEX_CSP).not.toMatch(/https?:/);
  });
});

describe("rendererBundled", () => {
  it("is on when packaged or opted into in development", () => {
    expect(rendererBundled({}, true)).toBe(true);
    expect(rendererBundled({ HUSH_DESKTOP_BUNDLED: "1" }, false)).toBe(true);
    expect(rendererBundled({ HUSH_DESKTOP_BUNDLED: "0" }, false)).toBe(false);
    expect(rendererBundled({}, false)).toBe(false);
  });
});
