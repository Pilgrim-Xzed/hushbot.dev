import { describe, expect, it } from "vitest";
import { campaignTag, stripUtm, tagOwnLinks, UTM_MEDIUM } from "./utm.js";

const tag = { host: "example.com", source: "x", campaign: "item123456789abc" };
const TAGS = "utm_source=x&utm_medium=social&utm_campaign=item123456789abc";

describe("campaignTag", () => {
  it("is the item id's first 16 characters", () => {
    expect(campaignTag("0123456789abcdef0123")).toBe("0123456789abcdef");
    expect(campaignTag("short-id")).toBe("short-id");
    expect(UTM_MEDIUM).toBe("social");
  });
});

describe("tagOwnLinks", () => {
  it("tags links to the owner's host and www. plus it, and nothing else", () => {
    const body = [
      "Try it: https://example.com/pricing",
      "Docs at https://www.example.com/docs and http://example.com",
      "Not ours: https://other.example/page https://blog.example.com/post https://example.com.evil.example/",
      "Plain example.com stays plain.",
    ].join("\n");
    expect(tagOwnLinks(body, tag)).toBe(
      [
        `Try it: https://example.com/pricing?${TAGS}`,
        `Docs at https://www.example.com/docs?${TAGS} and http://example.com?${TAGS}`,
        "Not ours: https://other.example/page https://blog.example.com/post https://example.com.evil.example/",
        "Plain example.com stays plain.",
      ].join("\n"),
    );
  });

  it("replaces existing utm parameters, keeps the others and the fragment as written", () => {
    expect(
      tagOwnLinks(
        "See https://example.com/a?ref=hn&utm_source=old&UTM_Campaign=old&b=%20c#plans",
        tag,
      ),
    ).toBe(`See https://example.com/a?ref=hn&b=%20c&${TAGS}#plans`);
    expect(tagOwnLinks("https://example.com/?utm_term=a#top", tag)).toBe(
      `https://example.com/?${TAGS}#top`,
    );
  });

  it("is idempotent", () => {
    const body = "New: https://example.com/new?ref=a and https://www.example.com/.";
    const once = tagOwnLinks(body, tag);
    expect(tagOwnLinks(once, tag)).toBe(once);
  });

  it("leaves punctuation and brackets after a link outside it", () => {
    expect(
      tagOwnLinks(
        "Read (https://example.com/guide). Or [the docs](https://example.com/docs)! Is it https://example.com/faq?",
        tag,
      ),
    ).toBe(
      `Read (https://example.com/guide?${TAGS}). Or [the docs](https://example.com/docs?${TAGS})! Is it https://example.com/faq?${TAGS}?`,
    );
    // A bracket the link opened stays in the link.
    expect(tagOwnLinks("https://example.com/wiki/Sync_(app), then", tag)).toBe(
      `https://example.com/wiki/Sync_(app)?${TAGS}, then`,
    );
  });

  it("matches the host however it is written, and skips links with credentials", () => {
    expect(tagOwnLinks("HTTPS://Example.COM/A", { ...tag, host: "www.Example.com." })).toBe(
      `HTTPS://Example.COM/A?${TAGS}`,
    );
    expect(tagOwnLinks("https://user:secret@example.com/", tag)).toBe(
      "https://user:secret@example.com/",
    );
    expect(tagOwnLinks("https://example.com/", { ...tag, host: " " })).toBe("https://example.com/");
  });

  it("encodes the source and campaign, and touches nothing without a link", () => {
    expect(tagOwnLinks("https://example.com/", { ...tag, source: "a b", campaign: "c&d" })).toBe(
      "https://example.com/?utm_source=a%20b&utm_medium=social&utm_campaign=c%26d",
    );
    for (const body of [
      "No links here.",
      "mailto:hello@example.com",
      "ftp://example.com/file",
      "",
    ]) {
      expect(tagOwnLinks(body, tag)).toBe(body);
    }
  });
});

describe("stripUtm", () => {
  it("removes utm parameters from every link and keeps the rest", () => {
    expect(
      stripUtm(
        "https://example.com/a?utm_source=x&ref=a#top and https://other.example/?utm_medium=social",
      ),
    ).toBe("https://example.com/a?ref=a#top and https://other.example/");
  });

  it("leaves a link without utm parameters exactly as written", () => {
    for (const body of [
      "https://example.com/a?b=1&&c=2",
      "https://example.com/?",
      "Text only.",
      "https://example.com/(x)",
    ]) {
      expect(stripUtm(body)).toBe(body);
    }
  });

  it("lets the duplicate guard see a tagged body as the body it came from", () => {
    for (const body of [
      "Ship faster: https://example.com/start",
      "Ship faster: https://example.com/start?ref=a",
      "Ship faster: https://example.com/start?utm_source=old&ref=a.",
      "No link at all.",
    ]) {
      const tagged = tagOwnLinks(body, tag);
      expect(stripUtm(tagged)).toBe(stripUtm(body));
    }
  });
});
