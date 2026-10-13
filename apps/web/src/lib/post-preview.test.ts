import { MARKETING_ITEM_CHANNELS } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  articleOpening,
  cardLink,
  displayUrl,
  firstLink,
  firstSentence,
  foldText,
  hashtagCount,
  INSTAGRAM_FOLD,
  isComment,
  LINKEDIN_FOLD,
  linkHost,
  needsShowHnLink,
  POST_BRAND_FALLBACK,
  platformOf,
  postBrand,
  postHandle,
  postLimit,
  postTokens,
  preheaderOf,
  previewPlatform,
  previewShowsTitle,
  subredditOf,
  threadLimits,
  threadsThread,
  xCostNote,
  xThread,
} from "./post-preview";

const sentence = (index: number) =>
  `Sentence ${index} says one plain thing about practice papers and exam days.`;

describe("platformOf", () => {
  it("reads a draft's free-text channel tolerantly", () => {
    const cases: [string, ReturnType<typeof platformOf>][] = [
      ["X", "x"],
      ["X / Twitter", "x"],
      ["tweet", "x"],
      ["Twitter thread", "x"],
      ["LinkedIn", "linkedin"],
      ["Linked In post", "linkedin"],
      ["Reddit", "reddit"],
      ["r/SaaS", "reddit"],
      ["Hacker News", "hacker_news"],
      ["HN", "hacker_news"],
      ["Show HN", "hacker_news"],
      ["Instagram", "instagram"],
      ["IG caption", "instagram"],
      ["Threads", "threads"],
      ["Newsletter", "mail"],
      ["Email", "mail"],
      ["e-mail", "mail"],
      ["Blog", "article"],
      ["Article", "article"],
      ["CMS", "article"],
      ["Product Hunt", null],
      ["Podcast", null],
      ["   ", null],
    ];
    for (const [channel, platform] of cases)
      expect([channel, platformOf(channel)]).toEqual([channel, platform]);
  });

  it("maps every publish channel: posts to their network, the rest to a plain card", () => {
    expect(
      Object.fromEntries(MARKETING_ITEM_CHANNELS.map((channel) => [channel, platformOf(channel)])),
    ).toEqual({
      x: "x",
      linkedin: "linkedin",
      reddit: "reddit",
      hacker_news: "hacker_news",
      site: null,
      cms: "article",
      repo: null,
      video: null,
      mail: "mail",
    });
  });
});

describe("previewPlatform", () => {
  it("draws the networks as themselves, the owner's site and CMS as an article, mail as an email", () => {
    expect(
      Object.fromEntries(
        MARKETING_ITEM_CHANNELS.map((channel) => [channel, previewPlatform(channel)]),
      ),
    ).toEqual({
      x: "x",
      linkedin: "linkedin",
      reddit: "reddit",
      hacker_news: "hacker_news",
      site: "article",
      cms: "article",
      repo: null,
      video: null,
      mail: "mail",
    });
  });
});

describe("comments", () => {
  it("knows an item that answers a thread: a comment, a reply, or one naming the thread", () => {
    expect(isComment({ kind: "comment" })).toBe(true);
    expect(isComment({ kind: "reply" })).toBe(true);
    expect(isComment({ kind: "post", inReplyTo: "abc123" })).toBe(true);
    expect(isComment({ kind: "post" })).toBe(false);
    expect(isComment({ kind: "article", inReplyTo: undefined })).toBe(false);
  });

  it("says which previews print the title: a Reddit comment never does", () => {
    expect(previewShowsTitle("reddit", false)).toBe(true);
    expect(previewShowsTitle("reddit", true)).toBe(false);
    expect(previewShowsTitle("hacker_news", true)).toBe(true);
    expect(previewShowsTitle("article", false)).toBe(true);
    expect(previewShowsTitle("mail", false)).toBe(true);
    expect(previewShowsTitle("x", false)).toBe(false);
    expect(previewShowsTitle("linkedin", false)).toBe(false);
    expect(previewShowsTitle(null, false)).toBe(false);
  });
});

describe("postBrand and postHandle", () => {
  it("uses the brief's product name first", () => {
    expect(postBrand({ product: "  Plume   ", siteUrl: "https://example.org/" })).toBe("Plume");
    expect(postBrand({ product: "P".repeat(80) })).toHaveLength(60);
  });

  it("falls back to the site's name, then to a placeholder", () => {
    expect(
      postBrand({ siteTitle: "Exam practice | Plume", siteUrl: "https://example.org/exams" }),
    ).toBe("Plume");
    expect(postBrand({ siteUrl: "https://www.example.org/" })).toBe("Example");
    expect(postBrand({ product: " ", siteUrl: "not a site" })).toBe(POST_BRAND_FALLBACK);
    expect(postBrand({})).toBe(POST_BRAND_FALLBACK);
  });

  it("makes a handle from the brand, lowercased without spaces", () => {
    expect(postHandle("Plume")).toBe("plume");
    expect(postHandle("Acme & Co.")).toBe("acmeco");
    expect(postHandle("Crème_Brûlée")).toBe("crème_brûlée");
    expect(postHandle("!!!")).toBe("brand");
  });
});

describe("postTokens", () => {
  it("colours links, hashtags and mentions and leaves the rest as text", () => {
    expect(postTokens("Try example.org/practice with @tutor #WAEC2026 today")).toEqual([
      { kind: "text", text: "Try " },
      { kind: "link", text: "example.org/practice" },
      { kind: "text", text: " with " },
      { kind: "mention", text: "@tutor" },
      { kind: "text", text: " " },
      { kind: "tag", text: "#WAEC2026" },
      { kind: "text", text: " today" },
    ]);
  });

  it("does not read an address, a number or a link's fragment as a mention or tag", () => {
    expect(postTokens("Mail hi@example.org, we are #1").map((token) => token.kind)).toEqual([
      "text",
    ]);
    expect(postTokens("See https://example.com/#top").map((token) => token.kind)).toEqual([
      "text",
      "link",
    ]);
  });

  it("colours Reddit's r/ and u/ names only when asked", () => {
    expect(postTokens("Ask r/SaaS or u/founder").some((token) => token.kind === "mention")).toBe(
      false,
    );
    expect(
      postTokens("Ask r/SaaS or u/founder", { communities: true }).filter(
        (token) => token.kind === "mention",
      ),
    ).toEqual([
      { kind: "mention", text: "r/SaaS" },
      { kind: "mention", text: "u/founder" },
    ]);
  });
});

describe("links", () => {
  it("prints a link as X does and names its host", () => {
    expect(displayUrl("https://www.example.com/a/very/long/path/to/page")).toBe(
      "example.com/a/very/long/…",
    );
    expect(displayUrl("https://example.org/")).toBe("example.org/");
    expect(linkHost("https://WWW.Example.com/a")).toBe("example.com");
    expect(linkHost("example.org/practice")).toBe("example.org");
  });

  it("cards the last link and submits the first", () => {
    const text = "Read https://a.example.com then https://b.example.com.";
    expect(cardLink(text)).toBe("https://b.example.com");
    expect(firstLink(text)).toBe("https://a.example.com");
    expect(cardLink("No links")).toBeNull();
  });
});

describe("postLimit", () => {
  it("turns a hard limit red the moment it is passed", () => {
    expect(postLimit("Post", 280, 280, { hard: true }).state).toBe("ok");
    expect(postLimit("Post", 281, 280, { hard: true }).state).toBe("over");
  });

  it("follows the search meters for a soft limit: amber within 10% over, red beyond", () => {
    expect(postLimit("Subject", 60, 60, { hard: false }).state).toBe("ok");
    expect(postLimit("Subject", 66, 60, { hard: false }).state).toBe("warn");
    expect(postLimit("Subject", 67, 60, { hard: false }).state).toBe("over");
    expect(postLimit("Hashtags", 3, 30, { hard: true, unit: "hashtags" })).toEqual({
      label: "Hashtags",
      count: 3,
      limit: 30,
      unit: "hashtags",
      state: "ok",
    });
  });
});

describe("threads", () => {
  it("measures an X post by its weighted length, a link as 23", () => {
    const [post] = xThread(`Practise now: https://example.org/${"x".repeat(80)}`);
    expect(post).toEqual({
      text: `Practise now: https://example.org/${"x".repeat(80)}`,
      length: 14 + 23,
      link: `https://example.org/${"x".repeat(80)}`,
    });
  });

  it("splits a long X body into posts within 280 and labels each meter", () => {
    const posts = xThread(Array.from({ length: 9 }, (_, index) => sentence(index)).join(" "));
    expect(posts.length).toBe(3);
    for (const post of posts) expect(post.length).toBeLessThanOrEqual(280);
    expect(threadLimits(posts, 280).map((limit) => limit.label)).toEqual([
      "Post 1",
      "Post 2",
      "Post 3",
    ]);
    expect(threadLimits(xThread("One post"), 280).map((limit) => limit.label)).toEqual(["Post"]);
  });

  it("lets a Threads post run to 500 characters", () => {
    const body = Array.from({ length: 6 }, (_, index) => sentence(index)).join(" ");
    expect(xThread(body).length).toBe(2);
    expect(threadsThread(body)).toHaveLength(1);
    const long = Array.from({ length: 9 }, (_, index) => sentence(index)).join(" ");
    const posts = threadsThread(long);
    expect(posts).toHaveLength(2);
    for (const post of posts) expect(post.length).toBeLessThanOrEqual(500);
  });

  it("notes the estimate, and that a link costs more", () => {
    expect(xCostNote(xThread("Hi"), undefined)).toBeNull();
    expect(xCostNote(xThread("Hi"), 2)).toBe("About $0.02");
    expect(xCostNote(xThread("See https://example.org"), 20)).toBe(
      "About $0.20 · a post with a link costs more",
    );
  });
});

describe("foldText", () => {
  it("folds LinkedIn at three lines", () => {
    expect(foldText("One\nTwo\nThree\nFour\nFive", LINKEDIN_FOLD)).toEqual({
      head: "One\nTwo\nThree",
      folded: true,
    });
    expect(foldText("One\nTwo\nThree", LINKEDIN_FOLD)).toEqual({
      head: "One\nTwo\nThree",
      folded: false,
    });
  });

  it("folds at a word near the character mark", () => {
    const body = "word ".repeat(40).trim();
    const { head, folded } = foldText(body, INSTAGRAM_FOLD);
    expect(folded).toBe(true);
    expect(head.length).toBeLessThanOrEqual(125);
    expect(head.endsWith("word")).toBe(true);
    expect(foldText("Short caption #study", INSTAGRAM_FOLD)).toEqual({
      head: "Short caption #study",
      folded: false,
    });
  });
});

describe("network rules", () => {
  it("finds the subreddit in the rule, then the title, then the body", () => {
    expect(subredditOf({ rule: "r/SaaS: no self-promotion", title: "In r/startups" })).toBe(
      "r/SaaS",
    );
    expect(subredditOf({ title: "Feedback for r/startups", body: "r/other" })).toBe("r/startups");
    expect(subredditOf({ body: "Posting in r/edtech_ng today" })).toBe("r/edtech_ng");
    expect(subredditOf({ title: "A post", body: "No community named" })).toBe("r/community");
    // A draft's channel label names its community before anything else does.
    expect(subredditOf({ channel: "r/SaaS", rule: "r/startups: be kind" })).toBe("r/SaaS");
  });

  it("asks a Show HN without a link for one", () => {
    expect(needsShowHnLink("Show HN: Plume, exam practice", "We built it.")).toBe(true);
    expect(needsShowHnLink("Show HN: Plume", "Try https://example.org")).toBe(false);
    expect(needsShowHnLink("Ask HN: How do you revise?", "No link")).toBe(false);
  });

  it("counts hashtags as Instagram does", () => {
    expect(hashtagCount("#study #WAEC #exam2026 x#no #1 &#38;")).toBe(3);
  });

  it("takes an email's preheader from its first line of text", () => {
    expect(preheaderOf("\n\n**Hello** friends,\nmore below")).toBe("Hello friends,");
    expect(preheaderOf("## This week\n\nNews")).toBe("This week");
    expect(preheaderOf("  ")).toBe("");
  });

  it("describes an article by its first sentence and opens it by two paragraphs", () => {
    const body = "# Exam tips\n\nPractise daily. Then rest well.\n\nSecond paragraph.\n\nThird.";
    expect(firstSentence(body)).toBe("Practise daily.");
    expect(firstSentence("No full stop here")).toBe("No full stop here");
    expect(articleOpening(body)).toEqual(["Practise daily. Then rest well.", "Second paragraph."]);
    expect(articleOpening("Read [the guide](https://example.com) `now`")).toEqual([
      "Read the guide now",
    ]);
  });
});
