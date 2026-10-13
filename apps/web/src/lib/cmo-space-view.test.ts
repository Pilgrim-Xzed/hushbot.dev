import type { MarketingItem, PageSummary, Space } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import {
  AUTOPILOT,
  at,
  DESTINATIONS,
  DRAFT_OTHER,
  DRAFT_X,
  feedOf,
  HANDOFF,
  ledgerItem,
  NOW,
  PROPOSED,
  SENDING,
  SHIPPED_X,
  SKIPPED,
  spaceOf,
  TIMED_ARTICLE,
} from "../test-cmo-space";
import type { ContentEntry } from "./cmo-space-view";
import {
  CMO_VIEW_NAMES,
  CMO_VIEWS,
  channelsPresent,
  cmoPageGroups,
  consentLine,
  contentEntries,
  draftChannel,
  entryPlatform,
  filterEntries,
  groupCounts,
  isCmoView,
  itemChannel,
  itemEntryKey,
  metaLine,
  needChip,
  shortDate,
  statusWord,
} from "./cmo-space-view";
import { clockLabel } from "./feed";

const UTC = { now: NOW, timeZone: "UTC" };
const keys = (entries: readonly ContentEntry[]) => entries.map((entry) => entry.key);
const byKey = (entries: readonly ContentEntry[], key: string) => {
  const found = entries.find((entry) => entry.key === key);
  if (!found) throw new Error(`Missing ${key}`);
  return found;
};

describe("views", () => {
  it("offers Pages, the Library, the Calendar and Results, and knows only those words", () => {
    expect(CMO_VIEWS).toEqual(["pages", "library", "calendar", "results"]);
    expect(CMO_VIEWS.map((view) => CMO_VIEW_NAMES[view])).toEqual([
      "Pages",
      "Library",
      "Calendar",
      "Results",
    ]);
    expect(isCmoView("calendar")).toBe(true);
    expect(isCmoView("results")).toBe(true);
    expect(isCmoView("board")).toBe(false);
    expect(isCmoView(null)).toBe(false);
  });
});

describe("contentEntries", () => {
  it("takes Needs you, Going out and Shipped from the Feed's sections, each in its own order (X4)", () => {
    const entries = contentEntries(feedOf(), null, NOW);
    const group = (name: string) => keys(entries.filter((entry) => entry.group === name));
    // Newest created first.
    expect(group("needs")).toEqual(["item:proposed-x", "item:stopped-x", "item:handoff-reddit"]);
    // Soonest out first.
    expect(group("going")).toEqual(["item:autopilot-x", "item:timed-article"]);
    // Newest out first; a row that never went out by when it last changed.
    expect(group("shipped")).toEqual(["item:failed-x", "item:shipped-x", "item:shipped-article"]);
    // No Space read: no drafts and no archive.
    expect(group("drafts")).toEqual([]);
    expect(group("archived")).toEqual([]);
  });

  it("never shows a proposal the Feed hid, such as one that expired (X4)", () => {
    const stale = ledgerItem({ id: "expired-proposal", createdAt: at(-50_000) });
    // An older field still lists it; the current sections do not.
    const feed = feedOf({ waiting: [HANDOFF, stale] });
    expect(keys(contentEntries(feed, spaceOf(), NOW))).not.toContain("item:expired-proposal");
  });

  it("falls back to an older API's waiting and shipped lists", () => {
    const {
      needsYou: _needs,
      goingOut: _going,
      ...old
    } = feedOf({
      waiting: [HANDOFF, SENDING],
      shipped: [SHIPPED_X],
    });
    const entries = contentEntries(old, null, NOW);
    expect(entries.map((entry) => [entry.key, entry.group])).toEqual([
      ["item:handoff-reddit", "needs"],
      ["item:sending-x", "going"],
      ["item:shipped-x", "shipped"],
    ]);
  });

  it("puts what is sending before anything timed in Going out", () => {
    const entries = contentEntries(feedOf({ goingOut: [AUTOPILOT, SENDING] }), null, NOW);
    expect(keys(entries.filter((entry) => entry.group === "going"))).toEqual([
      "item:sending-x",
      "item:autopilot-x",
    ]);
  });

  it("adds drafts, article and video pages, and the archive from the Space read", () => {
    const entries = contentEntries(feedOf(), spaceOf(), NOW);
    expect(keys(entries.filter((entry) => entry.group === "drafts"))).toEqual([
      `draft:${DRAFT_X.id}`,
      "article:page-article",
      `draft:${DRAFT_OTHER.id}`,
      "article:page-video",
    ]);
    expect(keys(entries.filter((entry) => entry.group === "archived"))).toEqual([
      "item:skipped-x",
      "item:expired-li",
    ]);
    // Groups follow the Library's order.
    expect([...new Set(entries.map((entry) => entry.group))]).toEqual([
      "needs",
      "going",
      "drafts",
      "shipped",
      "archived",
    ]);
  });

  it("lists a site page once with its fixes, where its most pressing fix stands", () => {
    const fix = (id: string, url: string, overrides: Partial<MarketingItem> = {}) =>
      ledgerItem({
        id,
        kind: "fix",
        channel: "site",
        status: "waiting",
        path: "handoff",
        destinationId: undefined,
        url,
        body: `title on ${url}: Before ${id} → After ${id}`,
        ...overrides,
      });
    const waiting = fix("fix-a", "https://example.com/pricing", { createdAt: at(-20) });
    const older = fix("fix-b", "https://example.com/pricing/", { createdAt: at(-90) });
    const done = fix("fix-c", "https://example.com/pricing#plans", {
      status: "published",
      publishedAt: at(-30),
      createdAt: at(-400),
    });
    const elsewhere = fix("fix-d", "https://example.com/guide", {
      status: "published",
      publishedAt: at(-10),
    });
    const skipped = fix("fix-e", "https://example.com/about", {
      status: "skipped",
      updatedAt: at(-5000),
    });
    // A fix whose change can't be read stays a row of its own.
    const unread = fix("fix-f", "https://example.com/pricing", { body: "Something to fix." });
    const entries = contentEntries(
      feedOf({ needsYou: [waiting, older, unread], goingOut: [], shipped: [done, elsewhere] }),
      spaceOf({ drafts: [], articles: [], archived: [skipped] }),
      NOW,
    );
    expect(entries.map((entry) => [entry.key, entry.group, entry.title])).toEqual([
      ["fixes:https://example.com/pricing", "needs", "example.com/pricing"],
      ["item:fix-f", "needs", unread.title],
      ["fixes:https://example.com/guide", "shipped", "example.com/guide"],
      ["fixes:https://example.com/about", "archived", "example.com/about"],
    ]);
    const pricing = byKey(entries, "fixes:https://example.com/pricing");
    if (pricing.kind !== "fixes") throw new Error("Not a page of fixes");
    // Oldest first; the done one stays with its page; the entry stands where its newest waiting one does.
    expect(pricing.page.fixes.map((item) => item.id)).toEqual(["fix-c", "fix-b", "fix-a"]);
    expect([pricing.lead.id, pricing.at, pricing.channel]).toEqual(["fix-a", at(-20), "fixes"]);
    expect(statusWord(pricing, UTC)).toBe("You post it");
    expect(metaLine(pricing, { ...UTC, destinations: DESTINATIONS })).toBe("3 fixes · You post it");
    expect(entryPlatform(pricing)).toBeNull();
    expect(needChip(pricing)).toBeNull();
    const guide = byKey(entries, "fixes:https://example.com/guide");
    expect(statusWord(guide, UTC)).toBe("Published");
    expect(metaLine(guide, { ...UTC, destinations: DESTINATIONS })).toBe(clockLabel(at(-10), UTC));
    // The Calendar opens a fix row by the same key.
    expect([itemEntryKey(done), itemEntryKey(unread), itemEntryKey(PROPOSED)]).toEqual([
      "fixes:https://example.com/pricing",
      "item:fix-f",
      "item:proposed-x",
    ]);
  });

  it("lists a row the server sent twice once, in the first group that has it", () => {
    const entries = contentEntries(feedOf(), spaceOf({ archived: [PROPOSED, SKIPPED] }), NOW);
    expect(entries.filter((entry) => entry.key === "item:proposed-x")).toHaveLength(1);
    expect(byKey(entries, "item:proposed-x").group).toBe("needs");
  });
});

describe("channels and filters", () => {
  it("names each ledger channel as the Library's menu does", () => {
    expect(itemChannel({ channel: "x", kind: "post" })).toBe("x");
    expect(itemChannel({ channel: "mail", kind: "outreach" })).toBe("mail");
    expect(itemChannel({ channel: "cms", kind: "article" })).toBe("articles");
    expect(itemChannel({ channel: "site", kind: "article" })).toBe("articles");
    expect(itemChannel({ channel: "site", kind: "fix" })).toBe("fixes");
    expect(itemChannel({ channel: "repo", kind: "pr" })).toBe("fixes");
    expect(itemChannel({ channel: "video", kind: "video" })).toBe("video");
  });

  it("reads a post block's free-text label", () => {
    expect(draftChannel("X / Twitter")).toBe("x");
    expect(draftChannel("r/SaaS")).toBe("reddit");
    expect(draftChannel("Show HN")).toBe("hacker_news");
    expect(draftChannel("Threads")).toBe("threads");
    expect(draftChannel("Instagram")).toBe("instagram");
    expect(draftChannel("Email newsletter")).toBe("mail");
    expect(draftChannel("Blog")).toBe("articles");
    expect(draftChannel("YouTube short")).toBe("video");
    expect(draftChannel("Podcast")).toBe("other");
  });

  it("lists only the channels present, in the menu's order", () => {
    expect(channelsPresent(contentEntries(feedOf(), spaceOf(), NOW))).toEqual([
      "x",
      "linkedin",
      "reddit",
      "articles",
      "video",
      "other",
    ]);
  });

  it("narrows by status and channel, and counts each group under the channel", () => {
    const entries = contentEntries(feedOf(), spaceOf(), NOW);
    expect(keys(filterEntries(entries, { status: "going", channel: "all" }))).toEqual([
      "item:autopilot-x",
      "item:timed-article",
    ]);
    expect(keys(filterEntries(entries, { status: "all", channel: "articles" }))).toEqual([
      "item:timed-article",
      "article:page-article",
      "item:shipped-article",
    ]);
    expect(filterEntries(entries, { status: "archived", channel: "reddit" })).toEqual([]);
    expect(groupCounts(entries, "all")).toEqual({
      needs: 3,
      going: 2,
      drafts: 4,
      shipped: 3,
      archived: 2,
    });
    expect(groupCounts(entries, "x")).toEqual({
      needs: 2,
      going: 1,
      drafts: 1,
      shipped: 2,
      archived: 1,
    });
  });
});

describe("words", () => {
  const entries = contentEntries(feedOf(), spaceOf(), NOW);
  const entry = (key: string) => byKey(entries, key);

  it("takes every ledger row's badge from receiptBadge, and names page entries", () => {
    expect(statusWord(entry("item:proposed-x"), UTC)).toBe("Needs you");
    expect(statusWord(entry("item:handoff-reddit"), UTC)).toBe("You post it");
    expect(statusWord(entry("item:autopilot-x"), UTC)).toBe("Goes out 2:30 PM");
    expect(statusWord(entry("item:shipped-x"), UTC)).toBe("Posted");
    expect(statusWord(entry("item:shipped-article"), UTC)).toBe("Published");
    expect(statusWord(entry("item:failed-x"), UTC)).toBe("Failed");
    expect(statusWord(entry("item:skipped-x"), UTC)).toBe("Skipped");
    expect(statusWord(entry("item:expired-li"), UTC)).toBe("Expired");
    expect(statusWord(entry(`draft:${DRAFT_X.id}`), UTC)).toBe("Draft");
    expect(statusWord(entry("article:page-article"), UTC)).toBe("Draft");
    expect(statusWord(entry("article:page-video"), UTC)).toBe("Video plan");
  });

  it("says where each entry goes, went or sits", () => {
    const options = { ...UTC, destinations: DESTINATIONS };
    expect(metaLine(entry("item:proposed-x"), options)).toBe("To X · About $0.02");
    expect(metaLine(entry("item:handoff-reddit"), options)).toBe("You post it");
    expect(metaLine(entry("item:autopilot-x"), options)).toBe("To X");
    expect(metaLine(entry("item:timed-article"), options)).toBe("To Example blog");
    const clock = (iso: string) => clockLabel(iso, UTC);
    expect(metaLine(entry("item:shipped-x"), options)).toBe(
      `${clock("2026-10-11T18:00:00.000Z")} · Live`,
    );
    expect(metaLine(entry("item:shipped-article"), options)).toBe(
      `${clock("2026-10-09T09:00:00.000Z")} · Removed`,
    );
    expect(metaLine(entry("item:failed-x"), options)).toBe("9:30 AM");
    expect(metaLine(entry("item:skipped-x"), options)).toBe(clock(SKIPPED.updatedAt));
    expect(metaLine(entry(`draft:${DRAFT_X.id}`), options)).toBe("On Campaign · approved");
    expect(metaLine(entry(`draft:${DRAFT_OTHER.id}`), options)).toBe("On Social");
    expect(metaLine(entry("article:page-video"), options)).toBe("On Media");
  });

  it("says whose say-so a row went out under (R4)", () => {
    expect(consentLine(AUTOPILOT, UTC)).toBe("Under your autopilot");
    expect(consentLine(TIMED_ARTICLE, UTC)).toBe("You approved 11:50 AM");
    expect(consentLine(ledgerItem({ id: "card", blockId: "publish-card" }), UTC)).toBe("On a card");
    // A draft sent under a standing grant was never proposed.
    expect(consentLine(ledgerItem({ id: "grant", grantId: "grant-drafts" }), UTC)).toBe(
      "Under your drafts grant",
    );
    expect(consentLine(HANDOFF, UTC)).toBeNull();
  });

  it("chips why a proposal waits, from marketingNeedLabel; nothing for a code it doesn't know (X4)", () => {
    expect(needChip(entry("item:stopped-x"))).toBe("You stopped it");
    expect(needChip(entry("item:proposed-x"))).toBeNull();
    const unknown = contentEntries(
      feedOf({ needsYou: [ledgerItem({ id: "newer", needs: "some_new_code" })] }),
      null,
      NOW,
    );
    expect(needChip(byKey(unknown, "item:newer"))).toBeNull();
    const noMandate = contentEntries(
      feedOf({ needsYou: [ledgerItem({ id: "plain", needs: "no_mandate" })] }),
      null,
      NOW,
    );
    expect(needChip(byKey(noMandate, "item:plain"))).toBeNull();
    // Only a proposal carries a hold.
    expect(needChip(entry(`draft:${DRAFT_X.id}`))).toBeNull();
  });

  it("previews each kind as it will show", () => {
    expect(entryPlatform(entry("item:proposed-x"))).toBe("x");
    expect(entryPlatform(entry("item:timed-article"))).toBe("article");
    expect(entryPlatform(entry(`draft:${DRAFT_X.id}`))).toBe("x");
    expect(entryPlatform(entry(`draft:${DRAFT_OTHER.id}`))).toBeNull();
    expect(entryPlatform(entry("article:page-article"))).toBe("article");
    expect(entryPlatform(entry("article:page-video"))).toBeNull();
    const fix = contentEntries(
      feedOf({ needsYou: [ledgerItem({ id: "fix", kind: "fix", channel: "site" })] }),
      null,
      NOW,
    );
    expect(entryPlatform(byKey(fix, "item:fix"))).toBeNull();
  });

  it("dates a shipped post the way its network dates an older one", () => {
    expect(shortDate("2026-10-11T18:00:00.000Z", UTC)).toBe("Oct 11");
    expect(shortDate("2025-03-02T10:00:00.000Z", UTC)).toBe("Mar 2, 2025");
  });
});

describe("cmoPageGroups", () => {
  const SPACE: Space = {
    id: "test-cmo-space",
    name: "Example Co · Marketing",
    pageCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const page = (
    id: string,
    title: string,
    parentId: string | null,
    position: number,
    role?: PageSummary["role"],
  ): PageSummary => ({
    id,
    spaceId: SPACE.id,
    parentId,
    title,
    position,
    revision: 1,
    updatedBy: "bot",
    updatedAt: at(-position),
    ...(role ? { role } : {}),
  });

  it("groups by section, fixed pages first, and counts what sits under each", () => {
    const pages = [
      page("strategy", "Strategy", null, 0, "strategy"),
      page("content", "Content", null, 2, "content"),
      page("own", "Owner notes", "strategy", 9),
      page("voice", "Voice", "strategy", 1, "voice"),
      page("brief", "Product brief", "strategy", 0, "brief"),
      page("media", "Media", "content", 0, "media"),
      page("article", "Articles/Guide", "media", 0),
      page("loose", "Loose page", null, 5),
    ];
    const groups = cmoPageGroups(SPACE, pages);
    expect(
      groups?.map((group) => [
        group.title,
        group.section?.id ?? null,
        group.pages.map(({ page: shown, count }) => `${shown.title}:${count}`),
      ]),
    ).toEqual([
      ["Strategy", "strategy", ["Product brief:0", "Voice:0", "Owner notes:0"]],
      ["Content", "content", ["Media:1"]],
      ["Other pages", null, ["Loose page:0"]],
    ]);
  });

  it("is null without roles, so an older API's Space stays flat", () => {
    expect(cmoPageGroups(SPACE, [page("a", "A", null, 0)])).toBeNull();
  });
});
