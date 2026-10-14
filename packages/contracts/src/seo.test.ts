import { describe, expect, it } from "vitest";
import {
  SeoBindInputSchema,
  SeoPathSchema,
  SeoPrepareInputSchema,
  SeoSiteUrlSchema,
  SeoSourceShaSchema,
} from "./seo.js";

describe("SEO boundaries", () => {
  it.each(["../a", "a/../b", "/root", "a\\b", "a//b", "a\u0000b"])(
    "refuses unsafe repository path %s",
    (path) => {
      expect(SeoPathSchema.safeParse(path).success).toBe(false);
    },
  );
  it.each([
    "http://example.com/",
    "https://user:password@example.com/",
    "https://example.com/?token=secret",
    "https://example.com/#section",
  ])("refuses non-public-HTTPS URL shape %s", (site) => {
    expect(SeoSiteUrlSchema.safeParse(site).success).toBe(false);
  });
  it("pins exact Git hash lengths", () => {
    expect(SeoSourceShaSchema.safeParse("a".repeat(40)).success).toBe(true);
    expect(SeoSourceShaSchema.safeParse("a".repeat(64)).success).toBe(true);
    expect(SeoSourceShaSchema.safeParse("a".repeat(41)).success).toBe(false);
  });
  it("requires owner binding CAS and bounded file proposals", () => {
    const binding = {
      botId: "bot",
      connectionId: "connection",
      repoId: "1",
      baseBranch: "main",
      siteRoot: "",
      siteUrl: "https://example.com/",
    };
    expect(SeoBindInputSchema.safeParse(binding).success).toBe(false);
    expect(SeoBindInputSchema.safeParse({ ...binding, expectedVersion: null }).success).toBe(true);
    expect(
      SeoPrepareInputSchema.safeParse({
        botId: "bot",
        sourceSha: "a".repeat(40),
        title: "Fix",
        summary: "Fix title",
        files: Array.from({ length: 13 }, (_, index) => ({
          path: `${index}.html`,
          content: "text",
        })),
      }).success,
    ).toBe(false);
  });
});
