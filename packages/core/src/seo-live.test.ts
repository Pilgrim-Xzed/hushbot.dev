import type { SeoLiveExpectation } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { SafeFetchResult } from "./safe-fetch.js";
import { createSeoLiveVerifier } from "./seo-live.js";

const site = "https://product.example/";
const expectations: SeoLiveExpectation[] = [
  { path: "/", kind: "title", value: "Product & teams" },
  { path: "/", kind: "description", value: "Plan your work." },
  { path: "/", kind: "canonical", value: site },
];
const html =
  '<html><head><title>Product &amp; teams</title><meta name="description" content="Plan your work."><link rel="canonical" href="/"></head><body><main>Work together.</main></body></html>';
function fixture(patch: Partial<SafeFetchResult> = {}) {
  const fetchText = vi.fn(async () => ({
    status: 200,
    finalUrl: site,
    contentType: "text/html",
    text: html,
    ...patch,
  }));
  return { fetchText, verifier: createSeoLiveVerifier({ fetchText }) };
}

describe("live SEO verification", () => {
  it("matches exact metadata and reads a shared page once", async () => {
    const f = fixture();
    expect(await f.verifier.verify(site, expectations)).toBe(true);
    expect(f.fetchText).toHaveBeenCalledTimes(1);
    expect(await f.verifier.verify(site, [{ path: "/", kind: "title", value: "Product" }])).toBe(
      false,
    );
  });
  it.each([
    { text: html.replace("Plan your work.", "Old description") },
    { text: html.replace("</head>", "<title>Conflicting title</title></head>") },
    { text: html.replace("</head>", '<meta name="description" content="Other"></head>') },
  ])("refuses mismatched, ambiguous or redirected output", async (patch) => {
    expect(await fixture(patch).verifier.verify(site, expectations)).toBe(false);
  });
  it.each([
    { status: 404 },
    { finalUrl: "https://product.example/login" },
    { finalUrl: "https://preview.example/" },
    { contentType: "application/json" },
  ])("distinguishes unavailable pages from observed differences", async (patch) => {
    expect(await fixture(patch).verifier.verify(site, expectations)).toBeNull();
  });
  it("does not treat scripts, comments or metadata as visible content", async () => {
    const f = fixture({
      text: '<head><title>Hidden fact</title></head><!-- Hidden fact --><script>"Hidden fact"</script><body>Public fact</body>',
    });
    expect(
      await f.verifier.verify(site, [{ path: "/", kind: "contains", value: "Hidden fact" }]),
    ).toBe(false);
    expect(
      await f.verifier.verify(site, [{ path: "/", kind: "contains", value: "Public fact" }]),
    ).toBe(true);
  });
  it.each(["template", "noscript", "svg", "math", "iframe", "object"])(
    "does not verify metadata stored in a %s instead of the actual head",
    async (element) => {
      const f = fixture({
        text: `<html><head></head><body><${element}><title>Product &amp; teams</title><meta name="description" content="Plan your work."></${element}></body></html>`,
      });
      expect(await f.verifier.verify(site, expectations.slice(0, 2))).toBe(false);
    },
  );
  it("reads real head metadata even when a preceding template contains a different value", async () => {
    const f = fixture({
      text: html.replace(
        "<head>",
        '<head><template><title>Old</title><meta name="description" content="Old"></template>',
      ),
    });
    expect(await f.verifier.verify(site, expectations)).toBe(true);
  });
  it.each([
    "<html><body><title>Product &amp; teams</title></body></html>",
    "<html><head><div><title>Product &amp; teams</title></div></head></html>",
    "<html><head><title>Product &amp; teams</title>",
    "<html><head></head><head><title>Product &amp; teams</title></head></html>",
  ])("rejects missing, malformed or duplicate document heads", async (text) => {
    expect(await fixture({ text }).verifier.verify(site, expectations.slice(0, 1))).toBe(false);
  });
  it.each([
    "<div hidden><span>Hidden fact</span></div>",
    '<div aria-hidden="true"><span>Hidden fact</span></div>',
    '<div style="display: none !important"><span>Hidden fact</span></div>',
    '<div style="visibility: hidden">Hidden fact</div>',
    '<div style="content-visibility: hidden">Hidden fact</div>',
    "<template><span>Hidden fact</span></template>",
    "<noscript>Hidden fact</noscript>",
    "<title>Hidden fact</title>",
    "<script/>Hidden fact</script>",
  ])("does not count explicitly hidden content as page text", async (hidden) => {
    const f = fixture({
      text: `<html><head></head><body>${hidden}<p>Public fact</p></body></html>`,
    });
    expect(
      await f.verifier.verify(site, [{ path: "/", kind: "contains", value: "Hidden fact" }]),
    ).toBe(false);
    expect(
      await f.verifier.verify(site, [{ path: "/", kind: "contains", value: "Public fact" }]),
    ).toBe(true);
  });
  it("resolves canonical links using the document base and refuses ambiguous hidden metadata", async () => {
    const f = fixture({
      text: html.replace("<head>", '<head><base href="https://different.example/">'),
    });
    expect(await f.verifier.verify(site, expectations)).toBe(false);
    expect(
      await fixture({
        text: html.replace("</head>", '<meta hidden name="description" content="Other"></head>'),
      }).verifier.verify(site, expectations),
    ).toBe(false);
  });
  it("never verifies an empty list, private address or an unrelated product path", async () => {
    const f = fixture();
    expect(await f.verifier.verify(site, [])).toBeNull();
    expect(await f.verifier.verify("https://127.0.0.1/", expectations)).toBeNull();
    expect(await f.verifier.verify("https://product.example/app", expectations)).toBeNull();
    expect(
      await f.verifier.verify(site, [
        { path: "//another.example/", kind: "title", value: "Product" },
      ]),
    ).toBeNull();
    expect(
      await f.verifier.verify(site, [{ path: "/?secret=value", kind: "title", value: "Product" }]),
    ).toBeNull();
    expect(f.fetchText).not.toHaveBeenCalled();
  });
  it("uses fixed failure output even if the fetch error contains provider content", async () => {
    const fetchText = vi.fn(async () => {
      throw new Error("fixture-private-value");
    });
    expect(await createSeoLiveVerifier({ fetchText }).verify(site, expectations)).toBeNull();
  });
  it("never treats whitespace as evidence that page content changed", async () => {
    expect(
      await fixture().verifier.verify(site, [{ path: "/", kind: "contains", value: "   " }]),
    ).toBe(false);
  });
});
