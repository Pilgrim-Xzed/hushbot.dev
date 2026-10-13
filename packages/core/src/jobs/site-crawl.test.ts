import { describe, expect, it } from "vitest";
import {
  mapBounded,
  pageUrl,
  SITE_SNAPSHOT_SITEMAPS_MAX,
  safeTitle,
  sitemapPages,
} from "./site-crawl.js";
import { createFakeSafeFetch } from "./test-support.js";

const ORIGIN = "https://example.com";

describe("safeTitle", () => {
  it("records a title without control characters or the record separator, clipped", () => {
    expect(safeTitle(null)).toBe("no title");
    expect(safeTitle("   ")).toBe("no title");
    expect(safeTitle("\u0000\u0007")).toBe("no title");
    expect(safeTitle("Hush \u0000– quiet\u001f bots")).toBe("Hush – quiet bots");
    expect(safeTitle("Hush · quiet")).toBe("Hush - quiet");
    expect(safeTitle("x".repeat(100))).toBe(`${"x".repeat(79)}…`);
  });

  it("never cuts through a surrogate pair: the title goes into a JSON column", () => {
    // The emoji would straddle the cut; the whole pair goes, never half of it.
    const clipped = safeTitle(`${"x".repeat(78)}😀${"y".repeat(20)}`);
    expect(clipped).toBe(`${"x".repeat(78)}…`);
    // A lone surrogate would serialize as a \ud… escape, which JSON stores refuse.
    expect(JSON.stringify(clipped)).not.toContain("\\ud");
    expect(safeTitle(`${"x".repeat(77)}😀${"y".repeat(20)}`)).toBe(`${"x".repeat(77)}😀…`);
  });
});

describe("pageUrl", () => {
  it("keeps same-origin pages without their fragment and skips files", () => {
    expect(pageUrl(ORIGIN, `${ORIGIN}/about#team`)).toBe(`${ORIGIN}/about`);
    expect(pageUrl(ORIGIN, `${ORIGIN}/v1.2/notes`)).toBe(`${ORIGIN}/v1.2/notes`);
    expect(pageUrl(ORIGIN, `${ORIGIN}/logo.PNG`)).toBeNull();
    expect(pageUrl(ORIGIN, "https://other.example.org/")).toBeNull();
    expect(pageUrl(ORIGIN, "not a url")).toBeNull();
  });
});

describe("sitemapPages", () => {
  const sitemap = (locs: readonly string[], kind = "urlset") =>
    `<${kind}>${locs.map((loc) => `<${kind === "urlset" ? "url" : "sitemap"}><loc>${loc}</loc></${kind === "urlset" ? "url" : "sitemap"}>`).join("")}</${kind}>`;

  it("lists a urlset, and the same-origin children of an index up to the cap", async () => {
    const flat = createFakeSafeFetch({
      [`${ORIGIN}/sitemap.xml`]: sitemap([`${ORIGIN}/a`, `${ORIGIN}/b`]),
    });
    expect(await sitemapPages(flat, ORIGIN)).toEqual([`${ORIGIN}/a`, `${ORIGIN}/b`]);

    const children = Array.from(
      { length: SITE_SNAPSHOT_SITEMAPS_MAX + 1 },
      (_, i) => `${ORIGIN}/sitemap-${i}.xml`,
    );
    const index = createFakeSafeFetch({
      [`${ORIGIN}/sitemap.xml`]: sitemap(
        ["https://other.example.org/sitemap.xml", ...children],
        "sitemapindex",
      ),
      ...Object.fromEntries(children.map((child, i) => [child, sitemap([`${ORIGIN}/page-${i}`])])),
    });
    expect(await sitemapPages(index, ORIGIN)).toEqual(
      Array.from({ length: SITE_SNAPSHOT_SITEMAPS_MAX }, (_, i) => `${ORIGIN}/page-${i}`),
    );
    expect(index.calls.some((call) => call.url.includes("other.example.org"))).toBe(false);
  });

  it("is empty for a missing, unreadable or unknown sitemap", async () => {
    expect(await sitemapPages(createFakeSafeFetch({}), ORIGIN)).toEqual([]);
    expect(
      await sitemapPages(
        createFakeSafeFetch({ [`${ORIGIN}/sitemap.xml`]: { error: new Error("boom") } }),
        ORIGIN,
      ),
    ).toEqual([]);
    expect(
      await sitemapPages(
        createFakeSafeFetch({ [`${ORIGIN}/sitemap.xml`]: "<html><body>Not found</body></html>" }),
        ORIGIN,
      ),
    ).toEqual([]);
  });
});

describe("mapBounded", () => {
  it("keeps the input order whatever the completion order", async () => {
    const delays = [30, 5, 20, 1, 10, 2];
    const results = await mapBounded(delays, async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return ms;
    });
    expect(results).toEqual(delays);
  });
});
