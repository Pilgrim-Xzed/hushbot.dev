import type { MarketingItem } from "@hush/contracts";
import { MARKETING_ITEM_BODY_MAX_LENGTH } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { ledgerItem } from "../test-cmo-space";
import {
  fixChosen,
  fixOf,
  fixPageKey,
  fixPageResult,
  fixPages,
  fixRich,
  fixSiteName,
  fixUrlOf,
  fixVersions,
  pageLabel,
  parseFixBody,
} from "./fix-pages";

/** A fix row as the server writes one from an applied fixes card; Example Co on example.com. */
function fixRow(
  id: string,
  change: { kind: NonNullable<MarketingItem["fix"]>["kind"]; before: string; after: string },
  overrides: Partial<MarketingItem> = {},
  url = "https://example.com/pricing",
): MarketingItem {
  return ledgerItem({
    id,
    kind: "fix",
    channel: "site",
    status: "waiting",
    path: "handoff",
    destinationId: undefined,
    title: `${change.kind} on ${url}`,
    body: `${change.kind} on ${url}: ${change.before} → ${change.after}`,
    url,
    fix: { ...change, why: "Names the product." },
    ...overrides,
  });
}

describe("pages", () => {
  it("keys a page by scheme, host, path and query, a trailing slash or fragment aside", () => {
    expect(fixPageKey("https://example.com/guides/launch/")).toBe(
      "https://example.com/guides/launch",
    );
    expect(fixPageKey("https://example.com/guides/launch#faq")).toBe(
      "https://example.com/guides/launch",
    );
    expect(fixPageKey("https://example.com/pricing?plan=team")).toBe(
      "https://example.com/pricing?plan=team",
    );
    expect(fixPageKey(" not a url ")).toBe("not a url");
  });

  it("groups fixes by page in the order each page is first named", () => {
    const pages = fixPages([
      { id: "a", url: "https://example.com/pricing" },
      { id: "b", url: "https://example.com/guides/launch/" },
      { id: "c", url: "https://example.com/pricing/" },
    ]);
    expect(pages.map((page) => [page.key, page.fixes.map((fix) => fix.id)])).toEqual([
      ["https://example.com/pricing", ["a", "c"]],
      ["https://example.com/guides/launch", ["b"]],
    ]);
    expect(pageLabel("https://example.com/pricing/")).toBe("example.com/pricing");
  });
});

describe("parseFixBody", () => {
  it("reads an older row's text back into its change and its page", () => {
    expect(
      parseFixBody("title on https://example.com/pricing: Pricing → Example Co pricing"),
    ).toEqual({
      kind: "title",
      url: "https://example.com/pricing",
      before: "Pricing",
      after: "Example Co pricing",
    });
    // Values may span lines and carry colons of their own.
    expect(
      parseFixBody('schema on https://example.com/: None → {"@type": "FAQPage"}\n'),
    ).toMatchObject({ kind: "schema", before: "None", after: '{"@type": "FAQPage"}' });
  });

  it("reads nothing it can't be sure of", () => {
    // Not a fix's text, an unknown kind, an arrow inside a value, an empty side.
    expect(parseFixBody("Body of fix.")).toBeNull();
    expect(parseFixBody("banner on https://example.com/: A → B")).toBeNull();
    expect(parseFixBody("title on https://example.com/: A → B → C")).toBeNull();
    expect(parseFixBody("title on https://example.com/:  → B")).toBeNull();
    // A body the server cut short at the length cap.
    const long = `title on https://example.com/: A → ${"B".repeat(MARKETING_ITEM_BODY_MAX_LENGTH)}`;
    const cut = `${long.slice(0, MARKETING_ITEM_BODY_MAX_LENGTH - 1)}…`;
    expect(parseFixBody(cut)).toBeNull();
  });

  it("prefers a row's structured fix and its link, and reads older rows' text", () => {
    const row = fixRow("new", { kind: "meta", before: "Our plans.", after: "Compare plans." });
    expect(fixOf(row)).toEqual({
      kind: "meta",
      before: "Our plans.",
      after: "Compare plans.",
      why: "Names the product.",
    });
    expect(fixUrlOf(row)).toBe("https://example.com/pricing");
    const { fix: _fix, url: _url, ...older } = row;
    expect(fixOf(older)).toEqual({ kind: "meta", before: "Our plans.", after: "Compare plans." });
    expect(fixUrlOf(older)).toBe("https://example.com/pricing");
    // Only a fix has one.
    expect(fixOf({ ...row, kind: "post" })).toBeNull();
    expect(fixUrlOf({ ...row, kind: "post" })).toBeNull();
    expect(fixOf({ ...older, body: "Something else." })).toBeNull();
  });
});

describe("a page's result", () => {
  const title = fixRow("t1", { kind: "title", before: "Pricing", after: "Pricing | Example Co" });
  const retitle = fixRow(
    "t2",
    { kind: "title", before: "Pricing | Example Co", after: "Example Co plans" },
    { createdAt: "2026-10-12T00:00:00.000Z" },
  );
  const meta = fixRow("m1", { kind: "meta", before: "Our plans.", after: "Compare plans." });

  it("reads Now from the first fix of a field and After from the last one kept", () => {
    const all = [title, retitle, meta];
    expect(
      fixVersions(
        all.map((row) => row.fix!),
        "title",
        () => true,
      ),
    ).toEqual({
      now: "Pricing",
      after: "Example Co plans",
    });
    expect(
      fixVersions(
        all.map((row) => row.fix!),
        "title",
        (fix) => fix === title.fix,
      ),
    ).toEqual({
      now: "Pricing",
      after: "Pricing | Example Co",
    });
    expect(fixVersions([meta.fix!], "title", () => true)).toBeUndefined();
  });

  it("leaves out what the owner set aside, and what can't be read", () => {
    const skipped = { ...retitle, status: "skipped" as const };
    const { fix: _unread, ...unreadable } = {
      ...fixRow("x", { kind: "meta", before: "A", after: "B" }),
      body: "Something else.",
    };
    expect([fixChosen(title), fixChosen(skipped)]).toEqual([true, false]);
    expect(fixChosen({ status: "published" })).toBe(true);
    const result = fixPageResult(
      [title, skipped, meta, unreadable],
      { product: "Example Co", siteUrl: "https://example.com" },
      "https://example.com/pricing",
    );
    expect(result).toEqual({
      title: { now: "Pricing", after: "Pricing | Example Co" },
      description: { now: "Our plans.", after: "Compare plans." },
      rich: null,
      siteName: "Example Co",
    });
  });

  it("names the site from the new title's brand, else the product on its own site", () => {
    const own = { product: "Example Co", siteUrl: "https://www.example.com/" };
    expect(fixSiteName("https://example.com/a", { now: "A", after: "A | Brand" }, own)).toBe(
      "Brand",
    );
    expect(fixSiteName("https://example.com/a", { now: "A", after: "A" }, own)).toBe("Example Co");
    expect(fixSiteName("https://example.net/a", undefined, own)).toBeUndefined();
    expect(
      fixSiteName("https://example.com/a", undefined, { ...own, product: "x".repeat(31) }),
    ).toBeUndefined();
  });

  it("adds a schema fix's rich result only while it is kept", () => {
    const faq = JSON.stringify({
      "@type": "FAQPage",
      mainEntity: [{ "@type": "Question", name: "What is it?" }],
    });
    const schema = { kind: "schema" as const, before: "None", after: faq };
    expect(fixRich([schema], () => true)).toEqual({ type: "FAQPage", questions: ["What is it?"] });
    expect(fixRich([schema], () => false)).toBeNull();
  });
});
