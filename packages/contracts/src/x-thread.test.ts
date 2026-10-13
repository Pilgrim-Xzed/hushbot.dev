import { describe, expect, it } from "vitest";
import {
  plainLength,
  postLinks,
  splitPostThread,
  splitXThread,
  X_LINK_POST_CENTS,
  X_LINK_POST_MILLICENTS,
  X_POST_CENTS,
  X_POST_MILLICENTS,
  X_POST_WEIGHT_MAX,
  X_READ_MILLICENTS,
  X_THREAD_PARTS_MAX,
  X_URL_WEIGHT,
  xPostCents,
  xPostMillicents,
  xThreadCents,
  xThreadMillicents,
  xWeightedLength,
} from "./x-thread.js";

const sentence = (index: number) =>
  `Sentence ${index} says one plain thing about practice papers and exam days.`;

describe("postLinks", () => {
  it("finds scheme URLs and bare domains with their offsets", () => {
    const text = "Read https://example.com/guide and example.org/practice today";
    expect(postLinks(text)).toEqual([
      { url: "https://example.com/guide", start: 5, end: 30 },
      { url: "example.org/practice", start: 35, end: 55 },
    ]);
  });

  it("leaves sentence punctuation and an unopened parenthesis outside the link", () => {
    expect(postLinks("Visit https://example.com/a.").map((link) => link.url)).toEqual([
      "https://example.com/a",
    ]);
    expect(postLinks("(see example.org)").map((link) => link.url)).toEqual(["example.org"]);
    expect(postLinks("https://en.wikipedia.org/wiki/Foo_(bar)").map((link) => link.url)).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
    ]);
  });

  it("does not read addresses, file names or abbreviations as links", () => {
    expect(postLinks("Write to hi@example.org about Node.js, e.g. version 3.5")).toEqual([]);
    expect(postLinks("Open README.md or index.ts")).toEqual([]);
  });
});

describe("xWeightedLength", () => {
  it("counts Latin text once per character", () => {
    expect(xWeightedLength("Hello")).toBe(5);
    expect(xWeightedLength("a".repeat(X_POST_WEIGHT_MAX))).toBe(280);
  });

  it("counts every link as 23, however long", () => {
    expect(xWeightedLength(`See https://example.com/${"long/".repeat(30)}`)).toBe(4 + X_URL_WEIGHT);
    expect(xWeightedLength("Try example.org today")).toBe(4 + X_URL_WEIGHT + 6);
    expect(xWeightedLength("hi@example.org")).toBe(14);
  });

  it("counts other scripts and emoji twice", () => {
    expect(xWeightedLength("日本語")).toBe(6);
    expect(xWeightedLength("👍")).toBe(2);
    expect(xWeightedLength("👍🏽")).toBe(2);
    expect(xWeightedLength("👨‍👩‍👧")).toBe(2);
    expect(xWeightedLength("🇳🇬")).toBe(2);
    expect(xWeightedLength("1️⃣")).toBe(2);
    expect(xWeightedLength("© — “quoted”")).toBe(12);
  });

  it("counts composed text after NFC normalization", () => {
    expect(xWeightedLength("e\u0301")).toBe(1);
  });
});

describe("xPostCents", () => {
  it("prices a post with a scheme link higher, as the adapter always has", () => {
    expect(xPostCents("Hello")).toBe(X_POST_CENTS);
    expect(xPostCents("See https://example.com")).toBe(X_LINK_POST_CENTS);
    expect(xPostCents("HTTP://EXAMPLE.COM")).toBe(X_LINK_POST_CENTS);
    expect(xPostCents("No link here, example.com")).toBe(X_POST_CENTS);
  });
});

describe("xThreadCents", () => {
  it("prices each post of the thread on its own", () => {
    expect(X_THREAD_PARTS_MAX).toBe(6);
    expect(xThreadCents("Hello")).toBe(1.5);
    expect(xThreadCents("See https://example.com")).toBe(20);
    expect(xThreadCents("   ")).toBe(0);
    const plain = Array.from({ length: 8 }, (_, index) => sentence(index)).join(" ");
    const parts = splitXThread(plain);
    expect(parts.length).toBeGreaterThan(1);
    expect(xThreadCents(plain)).toBe(parts.length * X_POST_CENTS);
    const linked = `${plain}\n\nRead more at https://example.com/guide`;
    const linkedParts = splitXThread(linked);
    expect(linkedParts.filter((part) => part.includes("https://"))).toHaveLength(1);
    expect(xThreadCents(linked)).toBe((linkedParts.length - 1) * X_POST_CENTS + X_LINK_POST_CENTS);
  });
});

describe("X prices in millicents", () => {
  it("keeps every price a whole number, the same as the cents", () => {
    expect([X_POST_MILLICENTS, X_LINK_POST_MILLICENTS, X_READ_MILLICENTS]).toEqual([
      1_500, 20_000, 500,
    ]);
    expect([X_POST_CENTS, X_LINK_POST_CENTS]).toEqual([1.5, 20]);
    expect(xPostMillicents("Hello")).toBe(X_POST_MILLICENTS);
    expect(xPostMillicents("See https://example.com")).toBe(X_LINK_POST_MILLICENTS);
    expect(xPostMillicents("No link here, example.com")).toBe(X_POST_MILLICENTS);
  });

  it("prices a thread post by post", () => {
    expect(xThreadMillicents("Hello")).toBe(1_500);
    expect(xThreadMillicents("   ")).toBe(0);
    const plain = Array.from({ length: 8 }, (_, index) => sentence(index)).join(" ");
    const linked = `${plain}\n\nRead more at https://example.com/guide`;
    const parts = splitXThread(linked);
    expect(xThreadMillicents(linked)).toBe((parts.length - 1) * 1_500 + 20_000);
    for (const body of [plain, linked, "Hello"]) {
      expect(Number.isInteger(xThreadMillicents(body))).toBe(true);
      expect(xThreadMillicents(body)).toBe(xThreadCents(body) * 1000);
    }
  });
});

describe("splitXThread", () => {
  it("keeps a body that fits as one post, trimmed", () => {
    expect(splitXThread("  Short and sweet.  ")).toEqual(["Short and sweet."]);
    expect(splitXThread("   ")).toEqual([]);
  });

  it("cuts at the author's own numbering, keeping the markers and any lead-in", () => {
    const body = "A quick thread.\n1/ Practise every day.\n2/ Time yourself.\n3/5 Review mistakes.";
    expect(splitXThread(body)).toEqual([
      "A quick thread.",
      "1/ Practise every day.",
      "2/ Time yourself.",
      "3/5 Review mistakes.",
    ]);
  });

  it("ignores numbering that does not start at 1 or appears once", () => {
    expect(splitXThread("2/ Only a second step.\n3/ And a third.")).toEqual([
      "2/ Only a second step.\n3/ And a third.",
    ]);
    expect(splitXThread("1/ Just one.")).toEqual(["1/ Just one."]);
  });

  it("cuts a long body at paragraphs, then sentences, each post within 280", () => {
    const paragraphs = [0, 1, 2].map((group) =>
      [0, 1, 2].map((index) => sentence(group * 3 + index)).join(" "),
    );
    const body = paragraphs.join("\r\n\r\n");
    const parts = splitXThread(body);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(xWeightedLength(part)).toBeLessThanOrEqual(280);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(body.replace(/\s+/g, " "));
    expect(parts[0]).toBe(paragraphs[0]);
  });

  it("packs whole sentences, keeps line breaks inside a post, and never cuts a link", () => {
    const link = `https://example.com/${"x".repeat(200)}`;
    const body = `${sentence(1)}\n${sentence(2)} Read ${link} now. ${sentence(3)} ${sentence(4)}`;
    const parts = splitXThread(body);
    for (const part of parts) expect(xWeightedLength(part)).toBeLessThanOrEqual(280);
    expect(parts.filter((part) => part.includes(link))).toHaveLength(1);
    expect(parts[0]).toContain(`${sentence(1)}\n${sentence(2)}`);
  });

  it("cuts a word longer than a post by characters", () => {
    const parts = splitXThread("z".repeat(600));
    expect(parts.map((part) => part.length)).toEqual([280, 280, 40]);
  });

  it("splits a numbered part that is itself too long", () => {
    const long = Array.from({ length: 8 }, (_, index) => sentence(index)).join(" ");
    const parts = splitXThread(`1/ ${long}\n2/ Done.`);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts[0]?.startsWith("1/ ")).toBe(true);
    expect(parts.at(-1)).toBe("2/ Done.");
  });
});

describe("splitPostThread", () => {
  it("applies another network's limit and measure", () => {
    const body = Array.from({ length: 12 }, (_, index) => sentence(index)).join(" ");
    const parts = splitPostThread(body, 500, plainLength);
    expect(parts.length).toBe(2);
    for (const part of parts) expect(plainLength(part)).toBeLessThanOrEqual(500);
    expect(plainLength("日本語👍")).toBe(4);
  });
});
