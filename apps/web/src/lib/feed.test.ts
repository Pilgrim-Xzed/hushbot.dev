import type { MarketingFeed, MarketingItem, MarketingItemStatus } from "@hush/contracts";
import { LINKEDIN_POST_MAX_LENGTH, MARKETING_ITEM_STATUSES } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  MANDATE_X,
  QUEUED_X,
  SHIPPED_ARTICLE,
  SHIPPED_AUTOPILOT_THREAD,
  SHIPPED_AUTOPILOT_X,
} from "../test-autopilot";
import {
  DESTINATIONS,
  FEED,
  FEED_DELIVERING,
  FEED_FAILED_API,
  FEED_NOW,
  FEED_PUBLISHED_API,
  GOING_OUT_X,
  PROPOSED_ARTICLE,
  PROPOSED_X,
  SHIPPED_THREAD_INCOMPLETE,
  WAITING_REDDIT_POST,
} from "../test-marketing";
import {
  autopilotQueued,
  canTakeDown,
  clockLabel,
  consentOf,
  consentWord,
  dropItem,
  editProblem,
  FAILURE_COPY,
  feedHas,
  feedRowKind,
  goesOutAt,
  goingOutOf,
  needsYouOf,
  placeItem,
  receiptBadge,
  shippedOf,
  threadIncomplete,
  xCostLabel,
} from "./feed";
import { formatNextRun } from "./schedule-format";

const ids = (items: readonly MarketingItem[] | undefined) => items?.map((item) => item.id);

describe("sections", () => {
  it("reads a current API's sections as sent", () => {
    expect(ids(needsYouOf(FEED_NOW))).toEqual(ids(FEED_NOW.needsYou));
    expect(ids(goingOutOf(FEED_NOW))).toEqual([GOING_OUT_X.id]);
  });

  it("falls back to an older API's waiting and shipped, each in-flight item once", () => {
    const old: MarketingFeed = {
      ...FEED,
      waiting: [...FEED.waiting, FEED_DELIVERING],
      shipped: [FEED_DELIVERING, ...FEED.shipped],
    };
    expect(ids(needsYouOf(old))).toEqual(ids(FEED.waiting));
    expect(ids(goingOutOf(old))).toEqual([FEED_DELIVERING.id]);
    expect(ids(shippedOf(old))).toEqual(ids(FEED.shipped));
  });
});

describe("placeItem", () => {
  it("moves an approved proposal from Needs you to Going out and the legacy waiting list", () => {
    const sent = { ...PROPOSED_X, status: "authorized" as const, version: 2 };
    const next = placeItem(FEED_NOW, sent);
    expect(ids(next.needsYou)).not.toContain(PROPOSED_X.id);
    expect(ids(next.goingOut)?.[0]).toBe(PROPOSED_X.id);
    expect(ids(next.waiting)).toContain(PROPOSED_X.id);
    expect(ids(next.shipped)).not.toContain(PROPOSED_X.id);
  });

  it("replaces an edited item where it stood", () => {
    const edited = { ...PROPOSED_X, body: "Edited.", version: 2 };
    const next = placeItem(FEED_NOW, edited);
    expect(ids(next.needsYou)).toEqual(ids(FEED_NOW.needsYou));
    expect(next.needsYou?.[0]?.body).toBe("Edited.");
  });

  it("moves a posted item to Shipped and keeps absent sections absent", () => {
    const posted = { ...FEED.waiting[0]!, status: "published" as const, version: 2 };
    const next = placeItem(FEED, posted);
    expect(ids(next.waiting)).not.toContain(posted.id);
    expect(ids(next.shipped)?.[0]).toBe(posted.id);
    expect("needsYou" in next).toBe(false);
    expect("goingOut" in next).toBe(false);
  });

  it("takes a skipped item out of everything", () => {
    const skipped = { ...WAITING_REDDIT_POST, status: "skipped" as const };
    const next = placeItem(FEED_NOW, skipped);
    expect(ids(next.needsYou)).not.toContain(skipped.id);
    expect(ids(next.waiting)).not.toContain(skipped.id);
    expect(ids(dropItem(FEED_NOW, PROPOSED_X.id).needsYou)).not.toContain(PROPOSED_X.id);
  });
});

describe("feedHas", () => {
  it("finds a row in any section shown, in either API's shape", () => {
    expect(feedHas(FEED_NOW, PROPOSED_X.id)).toBe(true);
    expect(feedHas(FEED_NOW, GOING_OUT_X.id)).toBe(true);
    expect(feedHas(FEED_NOW, SHIPPED_THREAD_INCOMPLETE.id)).toBe(true);
    expect(feedHas(FEED, FEED.waiting[0]!.id)).toBe(true);
    expect(feedHas(dropItem(FEED_NOW, PROPOSED_X.id), PROPOSED_X.id)).toBe(false);
  });
});

describe("words", () => {
  it("prices an X body as it posts, rounded up to the cent", () => {
    expect(xCostLabel("One post.")).toBe("About $0.02");
    expect(xCostLabel("One post with https://example.com")).toBe("About $0.20");
    expect(xCostLabel(["A".repeat(250), "B".repeat(250)].join("\n\n"))).toBe("About $0.03");
  });

  it("says a time on the app's own clock: today the time alone, 12-hour, in the reader's locale", () => {
    const now = new Date("2026-10-12T08:00:00.000Z");
    expect(clockLabel("2026-10-12T10:30:00.000Z", { timeZone: "UTC", now, locale: "en-US" })).toBe(
      "10:30 AM",
    );
    expect(clockLabel("2026-10-12T21:05:00.000Z", { timeZone: "UTC", now, locale: "en-GB" })).toBe(
      "9:05 pm",
    );
    // In the owner's zone: 14:30 UTC is half past ten in the morning in New York.
    expect(
      clockLabel("2026-10-12T14:30:00.000Z", {
        timeZone: "America/New_York",
        now,
        locale: "en-US",
      }),
    ).toBe("10:30 AM");
  });

  it("names the date on any other day, as every other time in the app does", () => {
    const now = new Date("2026-10-12T08:00:00.000Z");
    const options = { timeZone: "UTC", now, locale: "en-GB" };
    expect(clockLabel("2026-10-13T09:05:00.000Z", options)).toBe("Tue 13 Oct, 9:05 am");
    expect(clockLabel("2026-10-27T09:05:00.000Z", options)).toBe("Tue 27 Oct, 9:05 am");
    expect(clockLabel("2026-10-02T09:05:00.000Z", options)).toBe("Fri 2 Oct, 9:05 am");
    expect(clockLabel("2027-01-01T09:00:00.000Z", options)).toBe("Fri, 1 Jan 2027, 9:00 am");
    for (const at of ["2026-10-13T09:05:00.000Z", "2027-01-01T09:00:00.000Z"]) {
      expect(clockLabel(at, options)).toBe(
        formatNextRun(new Date(at), { timeZone: "UTC", now, locale: "en-GB" }),
      );
    }
    // Late on the 11th in New York is not today there, though it is the 12th in UTC.
    expect(
      clockLabel("2026-10-12T02:00:00.000Z", {
        timeZone: "America/New_York",
        now: new Date("2026-10-12T14:00:00.000Z"),
        locale: "en-GB",
      }),
    ).toBe("Sun 11 Oct, 10:00 pm");
  });

  it("reads a zone this runtime doesn't know as the device's", () => {
    const now = new Date("2026-10-12T08:00:00.000Z");
    expect(() =>
      clockLabel("2026-10-12T10:30:00.000Z", { timeZone: "Not/AZone", now }),
    ).not.toThrow();
  });

  it("says when an item on its way goes out only while that is ahead", () => {
    const now = new Date("2026-10-12T08:00:00.000Z");
    const later = "2026-10-12T10:30:00.000Z";
    // An approved proposal that carries a time waits for it, authorized.
    const approved = { ...PROPOSED_X, status: "authorized" as const, scheduledFor: later };
    expect(goesOutAt(approved, now)).toBe(later);
    expect(goesOutAt({ ...approved, status: "scheduled" }, now)).toBe(later);
    // Due, sending, or no time: nothing to wait for.
    expect(goesOutAt(approved, new Date("2026-10-12T10:30:00.000Z"))).toBeNull();
    expect(goesOutAt({ ...approved, status: "delivering" }, now)).toBeNull();
    expect(goesOutAt({ ...approved, scheduledFor: undefined }, now)).toBeNull();
    expect(goesOutAt({ ...approved, status: "proposed" }, now)).toBeNull();
    expect(goesOutAt({ ...approved, path: "handoff" }, now)).toBeNull();
  });

  it("knows a thread whose head went out and a later post did not", () => {
    expect(threadIncomplete(SHIPPED_THREAD_INCOMPLETE)).toBe(true);
    expect(threadIncomplete({ ...SHIPPED_THREAD_INCOMPLETE, failure: undefined })).toBe(false);
    expect(threadIncomplete({ ...SHIPPED_THREAD_INCOMPLETE, status: "failed" })).toBe(false);
  });

  it("refuses an edit no network would take", () => {
    const paragraph = "A".repeat(270);
    expect(editProblem("x", Array.from({ length: 6 }, () => paragraph).join("\n\n"))).toBeNull();
    expect(editProblem("x", Array.from({ length: 7 }, () => paragraph).join("\n\n"))).toBe(
      "Too long for X: keep it to 6 posts.",
    );
    expect(editProblem("linkedin", "A".repeat(3000))).toBeNull();
    expect(editProblem("linkedin", "A".repeat(3001))).toBe("Too long for LinkedIn.");
    // The contract's limit, the one the server holds an owner's edit to.
    expect(editProblem("linkedin", "A".repeat(LINKEDIN_POST_MAX_LENGTH))).toBeNull();
    expect(editProblem("linkedin", "😀".repeat(LINKEDIN_POST_MAX_LENGTH))).toBeNull();
    expect(editProblem("reddit", "A".repeat(9000))).toBeNull();
  });
});

describe("receiptBadge", () => {
  const now = new Date("2026-10-12T08:00:00.000Z");
  const options = { now, timeZone: "UTC" };
  const badge = (item: MarketingItem) => receiptBadge(item, options);

  it("has one word for every status the ledger knows", () => {
    const words: Record<MarketingItemStatus, string | null> = {
      proposed: "Needs you",
      waiting: "You post it",
      authorized: "Sending…",
      scheduled: "Sending…",
      delivering: "Sending…",
      // An X post (this fixture) is "Posted"; only the owner's own site is "Published".
      published: "Posted",
      draft: "CMS draft",
      failed: "Failed",
      removed: "Removed",
      stale: "Outdated",
      expired: "Expired",
      skipped: "Skipped",
    };
    expect(Object.keys(words).sort()).toEqual([...MARKETING_ITEM_STATUSES].sort());
    for (const status of MARKETING_ITEM_STATUSES) {
      const path = status === "waiting" ? "handoff" : "api";
      expect(badge({ ...FEED_PUBLISHED_API, status, path }), status).toBe(words[status]);
    }
  });

  it("says when an item on its way goes out while that is ahead, and Sending… once due", () => {
    const later = "2026-10-12T10:30:00.000Z";
    const held = { ...GOING_OUT_X, status: "scheduled" as const, scheduledFor: later };
    expect(badge(held)).toBe(`Goes out ${clockLabel(later, options)}`);
    expect(badge({ ...held, status: "authorized" })).toBe(`Goes out ${clockLabel(later, options)}`);
    expect(receiptBadge(held, { now: new Date(later), timeZone: "UTC" })).toBe("Sending…");
    expect(badge(FEED_DELIVERING)).toBe("Sending…");
  });

  it("reads receipts with one word each: a post is Posted, the owner's site Published", () => {
    expect(badge(FEED_PUBLISHED_API)).toBe("Posted");
    expect(badge({ ...PROPOSED_ARTICLE, status: "published", path: "api" })).toBe("Published");
    expect(badge(SHIPPED_THREAD_INCOMPLETE)).toBe("Posted · thread incomplete");
    expect(badge(FEED_FAILED_API)).toBe("Failed");
    expect(badge({ ...PROPOSED_ARTICLE, status: "draft", path: "api" })).toBe("CMS draft");
    // The owner's own post reads the same as any post.
    expect(badge({ ...WAITING_REDDIT_POST, status: "published" })).toBe("Posted");
    expect(badge({ ...WAITING_REDDIT_POST, status: "removed" })).toBe("Removed");
  });

  it("says when the owner took an item down, and a removal a check found as Removed", () => {
    const taken = "2026-10-12T07:15:00.000Z";
    expect(badge({ ...SHIPPED_AUTOPILOT_X, status: "removed", takenDownAt: taken })).toBe(
      `Taken down ${clockLabel(taken, options)}`,
    );
    expect(badge({ ...SHIPPED_AUTOPILOT_X, status: "removed" })).toBe("Removed");
  });

  it("keeps the owner's own copy apart from what one tap sends", () => {
    expect(badge(WAITING_REDDIT_POST)).toBe("You post it");
    expect(badge(PROPOSED_X)).toBe("Needs you");
    expect(badge({ ...WAITING_REDDIT_POST, path: "browser" })).toBe("Needs you");
  });
});

describe("rows", () => {
  it("draws what the owner acts on as a post and everything else as a receipt", () => {
    expect(feedRowKind(PROPOSED_X)).toBe("post");
    expect(feedRowKind(WAITING_REDDIT_POST)).toBe("post");
    for (const item of [GOING_OUT_X, FEED_DELIVERING, FEED_PUBLISHED_API, FEED_FAILED_API]) {
      expect(feedRowKind(item)).toBe("receipt");
    }
  });

  it("draws an autopilot item waiting out its hold as a post the owner can stop", () => {
    expect(autopilotQueued(QUEUED_X)).toBe(true);
    expect(feedRowKind(QUEUED_X)).toBe("post");
    // Once it is sending, or the owner approved it (Post now), it is a receipt again.
    expect(feedRowKind({ ...QUEUED_X, status: "delivering" })).toBe("receipt");
    expect(feedRowKind({ ...QUEUED_X, approvedAt: "2026-10-12T12:00:00.000Z" })).toBe("receipt");
    // A grant's draft on its way is never the owner's to stop.
    const draft = { ...QUEUED_X, proposedHash: undefined };
    expect(autopilotQueued(draft)).toBe(false);
    expect(feedRowKind(draft)).toBe("receipt");
  });

  it("says why an action did not land in fixed words", () => {
    expect(Object.values(FAILURE_COPY)).toEqual([
      "That link is not for this channel.",
      "That changed elsewhere. Showing the latest.",
      "That item can’t change that way.",
      "Finish private sign-in, then try again.",
      "Something went wrong.",
    ]);
  });
});

describe("consentOf (R4, X2)", () => {
  const base = { ...FEED_PUBLISHED_API };
  const without = <K extends keyof MarketingItem>(item: MarketingItem, ...keys: K[]) => {
    const copy = { ...item };
    for (const key of keys) delete copy[key];
    return copy;
  };
  const bare = without(base, "grantId", "blockId", "proposedHash", "approvedAt");

  it("holds the table for every row: autopilot, owner, card, grant and none", () => {
    // autopilot: grantId and proposedHash set, no approvedAt.
    const autopilot = { ...bare, grantId: MANDATE_X.id, proposedHash: "a".repeat(64) };
    expect(consentOf(autopilot)).toBe("autopilot");
    expect(consentWord(autopilot)).toBe("autopilot");
    // owner: approvedAt set, whatever else the row carries.
    for (const owner of [
      { ...bare, approvedAt: "2026-10-12T08:00:00.000Z", proposedHash: "a".repeat(64) },
      { ...autopilot, approvedAt: "2026-10-12T08:00:00.000Z" },
      { ...bare, blockId: "publish-card", approvedAt: "2026-10-12T08:00:00.000Z" },
    ]) {
      expect(consentOf(owner)).toBe("owner");
      expect(consentWord(owner)).toBe("you approved");
    }
    // card: an api item a card sent, no approvedAt.
    const card = { ...bare, blockId: "publish-card" };
    expect(consentOf(card)).toBe("card");
    expect(consentWord(card)).toBe("you approved");
    // grant: a draft the drafts grant saved, never proposed; its badge reads CMS draft instead.
    const grant = { ...bare, grantId: "grant-drafts" };
    expect(consentOf(grant)).toBe("grant");
    expect(consentWord(grant)).toBeNull();
    // none: handoffs and everything else.
    expect(consentOf({ ...FEED_WAITING_HANDOFF })).toBeNull();
    expect(consentOf({ ...bare, path: "handoff", blockId: "publish-card" })).toBeNull();
    expect(consentOf({ ...bare, path: "browser", grantId: MANDATE_X.id })).toBeNull();
    expect(consentOf(bare)).toBeNull();
    expect(consentWord(bare)).toBeNull();
  });

  it("never reads a draft-grant row in delivering, with no proposedHash, as autopilot", () => {
    const delivering = { ...bare, status: "delivering" as const, grantId: "grant-drafts" };
    expect(consentOf(delivering)).toBe("grant");
    expect(autopilotQueued({ ...delivering, status: "scheduled" })).toBe(false);
    expect(receiptBadge(delivering, { now: new Date(), timeZone: "UTC" })).toBe(
      "Saving as a draft…",
    );
  });
});

const FEED_WAITING_HANDOFF = FEED.waiting[0]!;

describe("canTakeDown", () => {
  it("offers a single X post the api sent, once", () => {
    expect(canTakeDown(SHIPPED_AUTOPILOT_X, DESTINATIONS)).toBe(true);
    expect(canTakeDown(FEED_PUBLISHED_API, DESTINATIONS)).toBe(true);
    expect(
      canTakeDown(
        { ...SHIPPED_AUTOPILOT_X, takenDownAt: "2026-10-12T10:00:00.000Z" },
        DESTINATIONS,
      ),
    ).toBe(false);
    expect(canTakeDown({ ...SHIPPED_AUTOPILOT_X, status: "removed" }, DESTINATIONS)).toBe(false);
    expect(canTakeDown({ ...SHIPPED_AUTOPILOT_X, remoteId: undefined }, DESTINATIONS)).toBe(false);
    // The server takes down only at a known account (core canTakeDownMarketingItem).
    expect(canTakeDown({ ...SHIPPED_AUTOPILOT_X, destinationId: undefined }, DESTINATIONS)).toBe(
      false,
    );
    // What the owner posted by hand is theirs to take down.
    expect(canTakeDown({ ...SHIPPED_AUTOPILOT_X, path: "handoff" }, DESTINATIONS)).toBe(false);
  });

  it("offers a thread only with every reply id, or what a partial thread sent", () => {
    expect(canTakeDown(SHIPPED_AUTOPILOT_THREAD, DESTINATIONS)).toBe(true);
    // Slice 1 threads kept only the head.
    expect(canTakeDown({ ...SHIPPED_AUTOPILOT_THREAD, remoteParts: undefined }, DESTINATIONS)).toBe(
      false,
    );
    expect(
      canTakeDown({ ...SHIPPED_AUTOPILOT_THREAD, remoteParts: ["1234567894"] }, DESTINATIONS),
    ).toBe(false);
    expect(
      canTakeDown(
        { ...SHIPPED_AUTOPILOT_THREAD, remoteParts: ["1234567894"], failure: "provider" },
        DESTINATIONS,
      ),
    ).toBe(true);
    expect(canTakeDown(SHIPPED_THREAD_INCOMPLETE, DESTINATIONS)).toBe(false);
  });

  it("offers an article only at a CMS that can put it back to draft", () => {
    expect(canTakeDown(SHIPPED_ARTICLE, DESTINATIONS)).toBe(true);
    expect(canTakeDown(SHIPPED_ARTICLE, [])).toBe(false);
    const shopify = DESTINATIONS.map((destination) =>
      destination.kind === "cms" ? { ...destination, provider: "shopify" as const } : destination,
    );
    expect(canTakeDown(SHIPPED_ARTICLE, shopify)).toBe(false);
    expect(canTakeDown({ ...SHIPPED_ARTICLE, status: "draft" }, DESTINATIONS)).toBe(false);
  });

  it("never offers anything but an X post or an article", () => {
    const linkedin = { ...SHIPPED_AUTOPILOT_X, channel: "linkedin" as const };
    expect(canTakeDown(linkedin, DESTINATIONS)).toBe(false);
    expect(canTakeDown({ ...QUEUED_X }, DESTINATIONS)).toBe(false);
  });
});
