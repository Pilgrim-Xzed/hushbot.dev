import { describe, expect, it } from "vitest";
import type { MarketingItem } from "./marketing-items.js";
import { isOwnerPostedChannel, SOCIAL_CHANNELS } from "./marketing-items.js";
import { communityOf, isOpenableTarget, openTarget } from "./post-intents.js";
import { splitXThread } from "./x-thread.js";

type Openable = Parameters<typeof openTarget>[0];

const item = (overrides: Partial<MarketingItem>): Openable => ({
  channel: "x",
  kind: "post",
  title: "Launch post",
  body: "One page per launch.",
  ...overrides,
});

describe("openTarget", () => {
  it("opens X's composer with the first post of the thread, and LinkedIn's feed", () => {
    const body = ["A".repeat(250), "B".repeat(250)].join("\n\n");
    const x = openTarget(item({ body }));
    expect(x?.label).toBe("Open X");
    const url = new URL(x?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe("https://x.com/intent/post");
    expect(url.searchParams.get("text")).toBe(splitXThread(body)[0]);
    expect(openTarget(item({ channel: "linkedin" }))).toEqual({
      url: "https://www.linkedin.com/feed/",
      label: "Open LinkedIn",
      copy: "One page per launch.",
    });
  });

  it("copies what X's composer lacks: the rest of a thread, and nothing for one post", () => {
    const body = ["A".repeat(250), "B".repeat(250), "C".repeat(250)].join("\n\n");
    expect(openTarget(item({ body }))?.copy).toBe(splitXThread(body).slice(1).join("\n\n"));
    expect(openTarget(item({ body }))?.copy).not.toContain("A");
    // Post 1 is already written in: pasting it again would say it twice.
    expect(openTarget(item({}))?.copy).toBe("");
  });

  it("encodes apostrophes, parentheses and asterisks so the X page is shell-safe", () => {
    const body = "It's (not) a *drill*!";
    const url = openTarget(item({ body }))?.url ?? "";
    for (const escaped of ["%27", "%28", "%29", "%2A", "%21"]) expect(url).toContain(escaped);
    expect(url).toMatch(/^[A-Za-z0-9%._~:/?#&=+-]+$/);
    // The page still reads the post as written.
    expect(new URL(url).searchParams.get("text")).toBe(body);
  });

  it("opens a subreddit's submit page for a post and the thread for a comment", () => {
    const copy = "One page per launch.";
    expect(openTarget(item({ channel: "reddit", community: "r/SaaS" }))).toEqual({
      url: "https://www.reddit.com/r/SaaS/submit",
      label: "Open r/SaaS",
      copy,
    });
    expect(
      openTarget(item({ channel: "reddit", kind: "comment", inReplyTo: "abc123/def456" })),
    ).toEqual({
      url: "https://www.reddit.com/comments/abc123/_/def456",
      label: "Open thread",
      copy,
    });
    expect(openTarget(item({ channel: "reddit", kind: "comment", inReplyTo: "abc123" }))).toEqual({
      url: "https://www.reddit.com/comments/abc123",
      label: "Open thread",
      copy,
    });
  });

  it("finds an older Reddit post's community in its title or rule, and opens nothing without one", () => {
    expect(openTarget(item({ channel: "reddit", title: "Post in r/startups" }))?.url).toBe(
      "https://www.reddit.com/r/startups/submit",
    );
    expect(openTarget(item({ channel: "reddit", title: "A post" }))).toBeNull();
    // A comment without the thread it answers has nowhere to open.
    expect(
      openTarget(item({ channel: "reddit", kind: "reply", title: "Reply in r/sample" })),
    ).toBeNull();
    expect(
      openTarget(item({ channel: "reddit", kind: "comment", inReplyTo: "BAD ID" })),
    ).toBeNull();
  });

  it("opens nothing for channels without a composer to open", () => {
    for (const channel of ["hacker_news", "cms", "site", "repo", "video", "mail"] as const)
      expect(openTarget(item({ channel }))).toBeNull();
  });

  it("never names an account: no handle in any page it opens", () => {
    const urls = [
      openTarget(item({ body: "Ask @someone about it" }))?.url,
      openTarget(item({ channel: "linkedin" }))?.url,
      openTarget(item({ channel: "reddit", community: "r/SaaS" }))?.url,
      openTarget(item({ channel: "reddit", kind: "comment", inReplyTo: "abc123" }))?.url,
    ];
    for (const url of urls) {
      const parsed = new URL(url ?? "");
      expect(parsed.pathname).not.toMatch(/\/(?:u|user|in)\//);
      expect(parsed.pathname).not.toContain("@");
    }
  });
});

describe("isOpenableTarget", () => {
  it("allows https pages on X, LinkedIn and Reddit only", () => {
    expect(isOpenableTarget("https://x.com/intent/post?text=hi")).toBe(true);
    expect(isOpenableTarget("https://www.linkedin.com/feed/")).toBe(true);
    expect(isOpenableTarget("https://www.reddit.com/r/SaaS/submit")).toBe(true);
    expect(isOpenableTarget("http://x.com/intent/post")).toBe(false);
    expect(isOpenableTarget("https://evil.example/x.com")).toBe(false);
    expect(isOpenableTarget("https://x.com.evil.example/")).toBe(false);
    expect(isOpenableTarget("https://user:pass@x.com/")).toBe(false);
    expect(isOpenableTarget("javascript:alert(1)")).toBe(false);
    expect(isOpenableTarget("not a url")).toBe(false);
  });
});

describe("communityOf", () => {
  it("prefers the item's own community, then one its title or rule names", () => {
    expect(communityOf({ community: "r/SaaS", title: "In r/other" })).toBe("r/SaaS");
    expect(communityOf({ title: "Answer", rule: "Rules of r/startups apply" })).toBe("r/startups");
    expect(communityOf({ title: "Nothing here" })).toBeNull();
  });
});

describe("isOwnerPostedChannel", () => {
  it("is the social channels and mail", () => {
    for (const channel of SOCIAL_CHANNELS) expect(isOwnerPostedChannel(channel)).toBe(true);
    expect(isOwnerPostedChannel("mail")).toBe(true);
    for (const channel of ["site", "cms", "repo", "video", ""])
      expect(isOwnerPostedChannel(channel)).toBe(false);
  });
});
