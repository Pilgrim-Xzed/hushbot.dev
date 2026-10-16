import type { MarketingCard, MarketingPublishItem } from "@hush/contracts";
import { splitXThread } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { DraftLintBrand, DraftLintVoice } from "./draft-lint.js";
import { briefFacts, lintMarketingCard, sectionLines, voiceNeverSay } from "./draft-lint.js";

const quiet: DraftLintVoice = { neverSay: [] };
const brand: DraftLintBrand = { product: "Example Co", host: "example.com" };

function publish(...items: Partial<MarketingPublishItem>[]): MarketingCard {
  return {
    type: "publish",
    objective: "Announce the fictional launch",
    items: items.map((item, index) => ({
      id: `item-${index}`,
      kind: "post",
      channel: "x",
      title: "Launch note",
      body: "A short fictional post.",
      path: "handoff",
      ...item,
    })),
  };
}

function reasons(
  card: MarketingCard,
  voice = quiet,
  facts?: readonly string[],
  owner?: DraftLintBrand,
): string[] {
  const result = lintMarketingCard(card, voice, facts, owner);
  return result.ok ? [] : result.reasons;
}

/** Paragraphs X keeps whole: each one post, so the count is the thread's. */
const paragraphs = (count: number, paragraph: string) =>
  Array.from({ length: count }, () => paragraph).join("\n\n");

describe("draft lint", () => {
  it("passes cards without copy and copy within every limit", () => {
    const brief: MarketingCard = {
      type: "brief",
      product: "Fictional garden planner",
      audience: "Community gardens",
      promise: "Plan weekly jobs",
      facts: [],
      voice: "Clear",
      constraints: [],
      assumptions: [],
    };
    expect(lintMarketingCard(brief, quiet)).toEqual({ ok: true });
    expect(
      lintMarketingCard(
        publish({ body: "Two links https://a.example and https://b.example #one #two #three" }),
        quiet,
      ),
    ).toEqual({ ok: true });
  });

  it("holds each channel to its length, X post by post as its thread", () => {
    // 500 characters on X is a thread of two, not a refusal.
    const long = `${"a".repeat(240)} ${"b".repeat(259)}`;
    expect(splitXThread(long)).toHaveLength(2);
    expect(reasons(publish({ body: long }))).toEqual([]);
    expect(reasons(publish({ channel: "linkedin", body: "x".repeat(3001) }))).toEqual([
      "item-0: 3001 characters; linkedin allows 3000.",
    ]);
    expect(reasons(publish({ channel: "reddit", body: "x".repeat(3001) }))).toEqual([]);
    const drafts: MarketingCard = {
      type: "drafts",
      objective: "Explain shared planning",
      drafts: [
        {
          id: "tweet",
          channel: "X / Twitter",
          title: "Short",
          body: paragraphs(7, "y".repeat(200)),
        },
        { id: "mail", channel: "Newsletter", title: "Long", body: "z".repeat(300) },
      ],
    };
    expect(reasons(drafts)).toEqual(["tweet: a thread of 7 posts; keep to 6."]);
  });

  it("keeps an X thread to six posts, weighing emoji as two and links as 23", () => {
    // 278 letters and an emoji weigh 280: six such paragraphs are six posts.
    const emoji = `${"a".repeat(278)}😀`;
    expect(reasons(publish({ body: paragraphs(6, emoji) }))).toEqual([]);
    // One letter more and each paragraph is 281: the thread doubles.
    const heavier = `${"a".repeat(279)}😀`;
    expect(splitXThread(paragraphs(6, heavier))).toHaveLength(12);
    expect(reasons(publish({ body: paragraphs(6, heavier) }))).toEqual([
      "item-0: a thread of 12 posts; keep to 6.",
    ]);
    // However long the link, it weighs 23: 256 letters, a space and a link are one post of 280.
    const linked = `${"a".repeat(256)} https://example.com/${"p".repeat(80)}`;
    expect(splitXThread(paragraphs(2, linked))).toHaveLength(2);
    expect(reasons(publish({ body: paragraphs(2, linked) }))).toEqual([]);
    expect(splitXThread(paragraphs(2, `a${linked}`))).toHaveLength(4);
    expect(reasons(publish({ body: paragraphs(8, "Short post.") }))).toEqual([]);
    expect(reasons(publish({ body: paragraphs(8, `${"c".repeat(150)}.`) }))).toEqual([
      "item-0: a thread of 8 posts; keep to 6.",
    ]);
  });

  it("asks Reddit copy that names the product to say who wrote it, and keeps titles to Reddit's", () => {
    const reddit = (body: string, title = "Launch note") =>
      reasons(publish({ channel: "reddit", body, title }), quiet, undefined, brand);
    expect(reddit("We built Example Co for tide tables.")).toEqual([
      'item-0: names Example Co without saying you work on it; add a line such as "I work on Example Co."',
    ]);
    expect(reddit("See example.com/pricing for the plans.")).toEqual([
      'item-0: names Example Co without saying you work on it; add a line such as "I work on Example Co."',
    ]);
    expect(reddit("Example Co reads the tides. I work on Example Co.")).toEqual([]);
    expect(reddit("Disclosure: I'm the founder of example co.")).toEqual([]);
    expect(reddit("I’m on the team behind Example Co.")).toEqual([]);
    // A product it does not name, or no brand at all, needs no line.
    expect(reddit("Tide tables are hard to read.")).toEqual([]);
    expect(reasons(publish({ channel: "reddit", body: "Example Co rocks." }))).toEqual([]);
    expect(
      reasons(publish({ channel: "reddit", body: "Hi" }), quiet, undefined, {
        host: "example.com",
      }),
    ).toEqual([]);
    expect(
      reasons(publish({ channel: "reddit", body: "Try example.com" }), quiet, undefined, {
        host: "example.com",
      }),
    ).toEqual([
      'item-0: names example.com without saying you work on it; add a line such as "I work on example.com."',
    ]);
    // Reddit's own title limit holds even beyond the ledger's; a drafts card can carry one.
    const drafts: MarketingCard = {
      type: "drafts",
      objective: "Ask the community",
      drafts: [{ id: "r1", channel: "Reddit", title: "t".repeat(301), body: "A question." }],
    };
    expect(reasons(drafts)).toEqual(["r1: the title is 301 characters; Reddit allows 300."]);
  });

  it("refuses any Hacker News text", () => {
    expect(reasons(publish({ channel: "hacker_news", body: "Show HN: Example Co" }))).toEqual([
      "item-0: Hacker News bans generated text. Write a launch checklist on the Communities page instead.",
    ]);
    const drafts: MarketingCard = {
      type: "drafts",
      objective: "Launch",
      drafts: [{ id: "hn", channel: "Hacker News", title: "Show HN", body: "x".repeat(10) }],
    };
    expect(reasons(drafts)).toEqual([
      "hn: Hacker News bans generated text. Write a launch checklist on the Communities page instead.",
    ]);
  });

  it("lets an article on the owner's own site link and tag as it needs", () => {
    const links = "https://a.example https://b.example https://c.example #one #two #three #four";
    expect(reasons(publish({ kind: "article", channel: "cms", body: links }))).toEqual([]);
    expect(reasons(publish({ body: links }))).toEqual([
      "item-0: 4 hashtags; keep to 3.",
      "item-0: 3 links; keep to 2.",
    ]);
  });

  it("counts hashtags and links", () => {
    expect(reasons(publish({ body: "Go #one #two #three #four" }))).toEqual([
      "item-0: 4 hashtags; keep to 3.",
    ]);
    expect(
      reasons(publish({ body: "https://a.example http://b.example https://c.example/x?y=1" })),
    ).toEqual(["item-0: 3 links; keep to 2."]);
    // A fragment is not a hashtag.
    expect(reasons(publish({ body: "See https://a.example/#one #two #three #four" }))).toEqual([]);
  });

  it("flags the Voice page's never-say phrases, ignoring case", () => {
    const voice = { neverSay: ["best in class", " synergy ", ""] };
    expect(reasons(publish({ body: "A Best-in-class tool with real synergy." }), voice)).toEqual([
      'item-0: says "synergy", listed under Never say on the Voice page.',
    ]);
    expect(reasons(publish({ body: "Truly best in class." }), voice)).toEqual([
      'item-0: says "best in class", listed under Never say on the Voice page.',
    ]);
  });

  it("flags the product plugged by name outside quotes only", () => {
    expect(reasons(publish({ body: "Built with Hush, the quiet way to market." }))).toEqual([
      "item-0: names Hush outside quotes; the owner's product is the subject.",
    ]);
    expect(reasons(publish({ body: 'They said "Hush helped" and hush now, baby.' }))).toEqual([]);
    expect(
      reasons(publish({ body: "“Hush” in curly quotes is fine; hushed is not flagged." })),
    ).toEqual([]);
    expect(reasons(publish({ body: "“Hush” in curly quotes, then Hush." }))).toHaveLength(1);
    expect(reasons(publish({ body: "Powered by HUSH." }))).toHaveLength(1);
  });

  it("lets a brand whose product is Hush name it: the product is the subject", () => {
    const body = "Hush runs your marketing from its own computer.";
    for (const own of [
      { product: "Hush" },
      { product: "Hushbot", host: "hushbot.dev" },
      { host: "hushbot.dev" },
    ]) {
      expect(reasons(publish({ body }), quiet, undefined, own)).toEqual([]);
    }
    expect(reasons(publish({ body }), quiet, undefined, brand)).toHaveLength(1);
  });

  it("flags bodies repeated across the card", () => {
    expect(
      reasons(
        publish(
          { body: "Same copy twice." },
          { channel: "linkedin", body: "  same   copy TWICE. " },
          { channel: "reddit", body: "Different." },
        ),
      ),
    ).toEqual(["item-0 and item-1 have the same body."]);
  });

  it("checks figures against the brief's facts only when facts are given", () => {
    const body = "Cuts planning time 40% for 10,000 gardens, 2x faster since 2026 (see 12345).";
    expect(reasons(publish({ body }))).toEqual([]);
    expect(reasons(publish({ body }), quiet, [])).toEqual([
      `item-0: "40%" is not among the brief's facts; cite one or drop it.`,
      `item-0: "10,000" is not among the brief's facts; cite one or drop it.`,
      `item-0: "2x" is not among the brief's facts; cite one or drop it.`,
      `item-0: "12345" is not among the brief's facts; cite one or drop it.`,
    ]);
    expect(
      reasons(publish({ body }), quiet, [
        "40 percent less planning time (owner survey)",
        "10000 gardens on the waitlist",
        "2x faster than the spreadsheet",
        "Reference 12345",
      ]),
    ).toEqual([]);
  });

  it("collects every reason across items in card order", () => {
    const result = lintMarketingCard(
      publish({ body: paragraphs(7, "x".repeat(200)) }, { body: "#a #b #c #d" }),
      quiet,
    );
    expect(result).toEqual({
      ok: false,
      reasons: ["item-0: a thread of 7 posts; keep to 6.", "item-1: 4 hashtags; keep to 3."],
    });
  });

  it("reads the Voice page's never-say list and the brief's facts", () => {
    const voice = [
      "How the owner sounds.",
      "",
      "## Learned from your edits",
      "",
      "- 2026-10-11: x/Launch note: cut three words",
      "",
      "## Never say",
      "",
      "- best in class",
      "* synergy",
      "1. game-changing",
      "",
    ].join("\n");
    expect(voiceNeverSay(voice)).toEqual(["best in class", "synergy", "game-changing"]);
    expect(voiceNeverSay("## Never say\n")).toEqual([]);
    expect(voiceNeverSay("No sections here.")).toEqual([]);
    const brief = [
      "## Supported claims and sources",
      "",
      "- 40% faster planning (owner survey, 2026-09)",
      "Shared calendar — product page",
      "",
      "## Voice and constraints",
      "",
      "Not set.",
    ].join("\n");
    expect(briefFacts(brief)).toEqual([
      "40% faster planning (owner survey, 2026-09)",
      "Shared calendar — product page",
    ]);
    expect(sectionLines(brief, "## Voice and constraints")).toEqual(["Not set."]);
  });
});
