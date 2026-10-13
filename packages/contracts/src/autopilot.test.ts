import { describe, expect, it } from "vitest";
import {
  AI_DISCLOSURE_LINE,
  AUTOPILOT_DAYS,
  AUTOPILOT_OFFER_STREAK,
  AUTOPILOT_SCOPES,
  autopilotScopeName,
  BOT_PAUSED_TEXT,
  CONSENT_INTRO,
  CONSENT_VERSION,
  consentLines,
  holdLabel,
  isAutopilotScope,
  isUnpublishProvider,
  moneyLabel,
  NEVER_ON_ITS_OWN,
  PAUSE_REASONS,
  PauseReasonSchema,
  pauseText,
  QUIET_FROM_DEFAULT,
  QUIET_TO_DEFAULT,
  SCOPE_RULES,
  scopeForItem,
  UNPUBLISH_PROVIDERS,
} from "./autopilot.js";
import { CONNECTION_PROVIDERS } from "./connections.js";
import { MARKETING_ITEM_CHANNELS, MARKETING_ITEM_KINDS } from "./marketing-items.js";
import { X_THREAD_PARTS_MAX } from "./x-thread.js";

describe("autopilot scopes", () => {
  it("names the two scopes and their rules", () => {
    expect(AUTOPILOT_SCOPES).toEqual(["x_posts", "cms_publish"]);
    expect(SCOPE_RULES).toEqual({
      x_posts: {
        channel: "x",
        kind: "post",
        capDefault: 2,
        capMax: 5,
        gapMinutes: 180,
        holdDefault: 120,
        holdChoices: [30, 60, 120, 240, 480, 720],
        feeCapDefault: 500_000,
        feeCapChoices: [100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000],
      },
      cms_publish: {
        channel: "cms",
        kind: "article",
        capDefault: 1,
        capMax: 2,
        gapMinutes: 720,
        holdDefault: 240,
        holdChoices: [60, 120, 240, 480, 720, 1440],
      },
    });
    for (const scope of AUTOPILOT_SCOPES) {
      const rule = SCOPE_RULES[scope];
      expect(rule.capDefault).toBeLessThanOrEqual(rule.capMax);
      expect(rule.holdChoices).toContain(rule.holdDefault);
      expect(isAutopilotScope(scope)).toBe(true);
    }
    expect(SCOPE_RULES.x_posts.feeCapChoices).toContain(SCOPE_RULES.x_posts.feeCapDefault);
    for (const scope of ["cms_drafts", "repo_prs", "linkedin_posts", ""]) {
      expect(isAutopilotScope(scope)).toBe(false);
    }
    expect(X_THREAD_PARTS_MAX).toBe(6);
  });

  it("carries only X posts and CMS articles", () => {
    expect(scopeForItem({ channel: "x", kind: "post" })).toBe("x_posts");
    expect(scopeForItem({ channel: "cms", kind: "article" })).toBe("cms_publish");
    expect(scopeForItem({ channel: "x", kind: "comment" })).toBeNull();
    expect(scopeForItem({ channel: "x", kind: "reply" })).toBeNull();
    expect(scopeForItem({ channel: "linkedin", kind: "post" })).toBeNull();
    expect(scopeForItem({ channel: "cms", kind: "post" })).toBeNull();
    expect(scopeForItem({ channel: "site", kind: "article" })).toBeNull();
    let covered = 0;
    for (const channel of MARKETING_ITEM_CHANNELS) {
      for (const kind of MARKETING_ITEM_KINDS) {
        if (scopeForItem({ channel, kind }) !== null) covered += 1;
      }
    }
    expect(covered).toBe(2);
  });

  it("names each channel for the card", () => {
    expect(AUTOPILOT_SCOPES.map(autopilotScopeName)).toEqual(["X", "Articles"]);
  });

  it("keeps the lifecycle and consent constants", () => {
    expect(AUTOPILOT_DAYS).toBe(30);
    expect(CONSENT_VERSION).toBe(1);
    expect([QUIET_FROM_DEFAULT, QUIET_TO_DEFAULT]).toEqual([1260, 480]);
    expect(AI_DISCLOSURE_LINE).toBe("Drafted with AI.");
    expect(AUTOPILOT_OFFER_STREAK).toBe(10);
    expect(BOT_PAUSED_TEXT).toBe("Autopilot paused. Nothing goes out on its own.");
    expect(NEVER_ON_ITS_OWN).toBe("replies, messages, likes, follows and ads");
  });

  it("allows live articles only on CMS providers that can unpublish", () => {
    expect(UNPUBLISH_PROVIDERS).toEqual(["wordpress", "wordpress_com", "ghost", "webflow", "fake"]);
    for (const provider of UNPUBLISH_PROVIDERS) {
      expect(CONNECTION_PROVIDERS).toContain(provider);
      expect(isUnpublishProvider(provider)).toBe(true);
    }
    for (const provider of ["shopify", "notion", "framer", "wix", "sanity", "x", "google"]) {
      expect(isUnpublishProvider(provider), provider).toBe(false);
    }
  });
});

describe("autopilot words", () => {
  it("writes money from millicents, rounded up to the cent", () => {
    expect(moneyLabel(500_000)).toBe("$5");
    expect(moneyLabel(210)).toBe("$0.01");
    expect(moneyLabel(21_000)).toBe("$0.21");
    expect(moneyLabel(1_500)).toBe("$0.02");
    expect(moneyLabel(0)).toBe("$0");
    expect(moneyLabel(150_000)).toBe("$1.50");
    expect(moneyLabel(5_000_000)).toBe("$50");
    expect(moneyLabel(123_456_000)).toBe("$1,234.56");
    expect(moneyLabel(-10)).toBe("$0");
  });

  it("writes waits and gaps in minutes and hours", () => {
    expect(SCOPE_RULES.x_posts.holdChoices.map(holdLabel)).toEqual([
      "30 min",
      "1 h",
      "2 h",
      "4 h",
      "8 h",
      "12 h",
    ]);
    expect(SCOPE_RULES.cms_publish.holdChoices.map(holdLabel)).toEqual([
      "1 h",
      "2 h",
      "4 h",
      "8 h",
      "12 h",
      "24 h",
    ]);
    expect(holdLabel(0)).toBe("0 min");
    expect(holdLabel(90)).toBe("1 h 30 min");
    expect(holdLabel(180)).toBe("3 h");
  });

  it("explains every pause, for both channels", () => {
    expect(PAUSE_REASONS).toEqual([
      "removed",
      "reconnect",
      "rate_limit",
      "refused",
      "failures",
      "spend",
      "stops",
    ]);
    expect(PauseReasonSchema.safeParse("stops").success).toBe(true);
    expect(PauseReasonSchema.safeParse("tired").success).toBe(false);
    const x = PAUSE_REASONS.map((reason) => pauseText("x_posts", reason, 500_000));
    expect(x).toEqual([
      "Paused X: a post was removed.",
      "Paused X: reconnect X.",
      "Paused X: rate limited. It resumes on its own in 24 h.",
      "Paused X: X refused a post.",
      "Paused X: two posts failed.",
      "Paused X: its $5 for fees is used.",
      "X is back to Ask: you stopped 3 this week.",
    ]);
    expect(pauseText("x_posts", "spend")).toBe("Paused X: its fee limit is used.");
    const articles = PAUSE_REASONS.map((reason) => pauseText("cms_publish", reason));
    expect(articles).toEqual([
      "Paused Articles: an article was removed.",
      "Paused Articles: reconnect your blog.",
      "Paused Articles: rate limited. It resumes on its own in 24 h.",
      "Paused Articles: your blog refused an article.",
      "Paused Articles: two articles failed.",
      "Paused Articles: its fee limit is used.",
      "Articles are back to Ask: you stopped 3 this week.",
    ]);
  });
});

describe("consent lines", () => {
  const quiet = "9:00 PM–8:00 AM";

  it("states the X terms the owner allows", () => {
    expect(CONSENT_INTRO).toBe("Hush may post for you through each account’s official API.");
    expect(
      consentLines("x_posts", {
        cap: 2,
        holdMinutes: 120,
        feeCapMillicents: 500_000,
        quiet,
        destinationName: "X",
      }),
    ).toEqual([
      "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
      "Up to 2 a day, at least 3 h apart, never 9:00 PM–8:00 AM.",
      "Each waits 2 h in Going out, where you can stop or edit it.",
      "Up to $5 in X fees every 30 days.",
    ]);
    expect(
      consentLines("x_posts", {
        cap: 1,
        holdMinutes: 30,
        feeCapMillicents: 100_000,
        quiet: null,
        destinationName: "X",
      }),
    ).toEqual([
      "Original posts and threads from your plan. No replies, likes, follows, reposts or messages.",
      "Up to 1 a day.",
      "Each waits 30 min in Going out, where you can stop or edit it.",
      "Up to $1 in X fees every 30 days.",
    ]);
  });

  it("states the article terms, with the gap only above one a day", () => {
    const article = { holdMinutes: 240, destinationName: "Example Co blog" };
    expect(consentLines("cms_publish", { ...article, cap: 1, quiet })).toEqual([
      "Live articles from your Space.",
      "Up to 1 a day, never 9:00 PM–8:00 AM.",
      "Each waits 4 h in Going out, where you can stop or edit it.",
      "Take down puts it back to draft.",
    ]);
    expect(consentLines("cms_publish", { ...article, cap: 2, quiet })[1]).toBe(
      "Up to 2 a day, at least 12 h apart, never 9:00 PM–8:00 AM.",
    );
    expect(consentLines("cms_publish", { ...article, cap: 2, quiet: null })[1]).toBe(
      "Up to 2 a day, at least 12 h apart.",
    );
    expect(
      consentLines("cms_publish", {
        ...article,
        cap: 1,
        quiet: "9:00 PM–8:00 AM, New York time",
      })[1],
    ).toBe("Up to 1 a day, never 9:00 PM–8:00 AM, New York time.");
  });
});
