import type {
  Bot,
  Destination,
  MarketingFeed,
  MarketingItem,
  MarketingSpace,
  PageDraft,
  PageSummary,
  Space,
} from "@hush/contracts";
import { vi } from "vitest";

/*
 * Fictional rows for the CMO Space's Library tests: Example Co on
 * example.com, fixed ids and times only. `NOW` is the clock every test sets.
 */

export const NOW = new Date("2026-10-12T12:50:00.000Z");
export const MINUTE = 60_000;
/** An ISO time `minutes` from NOW (negative for the past). */
export const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE).toISOString();

export const CMO_BOT: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-cmo-space",
  createdAt: "2026-01-01T00:00:00.000Z",
};

export const DESTINATIONS: Destination[] = [
  { id: "conn-x:me", connectionId: "conn-x", provider: "x", kind: "social", name: "X account" },
  {
    id: "conn-wp:site",
    connectionId: "conn-wp",
    provider: "wordpress",
    kind: "cms",
    name: "Example blog",
    fields: [
      { id: "title", type: "text" },
      { id: "content", type: "html" },
    ],
  },
];

/** A ledger row; everything not given is a plain proposed X post. */
export function ledgerItem(overrides: Partial<MarketingItem> & { id: string }): MarketingItem {
  return {
    botId: CMO_BOT.id,
    kind: "post",
    channel: "x",
    status: "proposed",
    path: "api",
    destinationId: "conn-x:me",
    title: `Post ${overrides.id}`,
    body: `Body of ${overrides.id}.`,
    bodyHash: "a".repeat(64),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: at(-60),
    updatedAt: at(-60),
    ...overrides,
  };
}

export const PROPOSED = ledgerItem({
  id: "proposed-x",
  title: "Why one brief",
  body: "Most launch plans die in a doc nobody opens twice.",
  proposedHash: "a".repeat(64),
  createdAt: at(-30),
});
export const STOPPED = ledgerItem({
  id: "stopped-x",
  title: "Questions as hooks",
  body: "What would you cut from your launch?",
  proposedHash: "b".repeat(64),
  grantId: "grant-x",
  needs: "stopped",
  stoppedAt: at(-90),
  createdAt: at(-120),
});
export const HANDOFF = ledgerItem({
  id: "handoff-reddit",
  kind: "reply",
  channel: "reddit",
  status: "waiting",
  path: "handoff",
  destinationId: undefined,
  title: "Reply in r/startups",
  body: "We kept every launch in one page.",
  community: "r/startups",
  createdAt: at(-240),
});
/** An autopilot post holding in Going out: it goes out at 2:30 PM UTC, 1 h 40 m from NOW. */
export const AUTOPILOT = ledgerItem({
  id: "autopilot-x",
  status: "scheduled",
  title: "Ship notes, not decks",
  body: "Ship notes, not decks. A launch note is one page anyone can read in two minutes.",
  grantId: "grant-x",
  proposedHash: "d".repeat(64),
  scheduledFor: at(100),
  createdAt: at(-10),
  updatedAt: at(-10),
});
export const TIMED_ARTICLE = ledgerItem({
  id: "timed-article",
  kind: "article",
  channel: "cms",
  status: "authorized",
  destinationId: "conn-wp:site",
  title: "The launch checklist",
  body: "A launch week, day by day.",
  approvedAt: at(-60),
  scheduledFor: at(300),
});
export const SENDING = ledgerItem({
  id: "sending-x",
  status: "delivering",
  title: "Three lessons",
  approvedAt: at(-5),
  updatedAt: at(-5),
});
export const SHIPPED_X = ledgerItem({
  id: "shipped-x",
  status: "published",
  title: "Three launch lessons",
  body: "Three launch lessons from this quarter.",
  grantId: "grant-x",
  proposedHash: "e".repeat(64),
  remoteId: "1850000000000000001",
  publishedAt: "2026-10-11T18:00:00.000Z",
  checks: [{ at: "2026-10-11T19:00:00.000Z", state: "live" }],
  version: 3,
});
export const SHIPPED_ARTICLE = ledgerItem({
  id: "shipped-article",
  kind: "article",
  channel: "cms",
  status: "published",
  destinationId: "conn-wp:site",
  title: "How we plan a launch week",
  body: "Every launch starts with the same page.",
  approvedAt: "2026-10-09T08:00:00.000Z",
  url: "https://example.com/blog/launch-week",
  publishedAt: "2026-10-09T09:00:00.000Z",
  checks: [{ at: "2026-10-10T09:00:00.000Z", state: "removed" }],
});
export const FAILED = ledgerItem({
  id: "failed-x",
  status: "failed",
  title: "Pricing, plainly",
  failure: "rate_limit",
  approvedAt: at(-200),
  updatedAt: at(-200),
});
export const SKIPPED = ledgerItem({
  id: "skipped-x",
  status: "skipped",
  title: "Monday thoughts",
  updatedAt: at(-3000),
});
export const EXPIRED = ledgerItem({
  id: "expired-li",
  channel: "linkedin",
  status: "expired",
  title: "Hiring a launch writer",
  updatedAt: at(-6000),
});

export const DRAFT_X: PageDraft = {
  id: "page-campaign:0123456789abcdef",
  pageId: "page-campaign",
  pageTitle: "Campaign",
  channel: "x",
  title: "Day 2: the brief template",
  body: "Day 2 of launch week: the one-page brief template.",
  approved: true,
  updatedAt: at(-20),
};
export const DRAFT_OTHER: PageDraft = {
  id: "page-social:1",
  pageId: "page-social",
  pageTitle: "Social",
  channel: "Podcast",
  title: "Guest spot pitch",
  body: "A ten-minute talk on launch briefs.",
  approved: false,
  updatedAt: at(-400),
};

/** The Feed as a current API sends it. */
export function feedOf(overrides: Partial<MarketingFeed> = {}): MarketingFeed {
  return structuredClone({
    waiting: [HANDOFF],
    shipped: [SHIPPED_X, SHIPPED_ARTICLE, FAILED],
    runsToday: 3,
    runsCap: 40,
    editFreeRate: 0.75,
    needsYou: [PROPOSED, STOPPED, HANDOFF],
    goingOut: [AUTOPILOT, TIMED_ARTICLE],
    brand: { product: "Example Co", siteUrl: "https://example.com" },
    ...overrides,
  });
}

/** The Space read: two post blocks, an article and a video plan, and the archive. */
export function spaceOf(overrides: Partial<MarketingSpace> = {}): MarketingSpace {
  return structuredClone({
    spaceId: CMO_BOT.templateSpaceId ?? "",
    drafts: [DRAFT_X, DRAFT_OTHER],
    articles: [
      {
        pageId: "page-article",
        title: "How to write a product brief",
        kind: "article" as const,
        opening: "Start with who it is for.",
        revision: 2,
        updatedBy: "bot" as const,
        updatedAt: at(-200),
      },
      {
        pageId: "page-video",
        title: "Ten-minute brief",
        kind: "video" as const,
        opening: "One audience, one problem, one promise.",
        revision: 1,
        updatedBy: "bot" as const,
        updatedAt: at(-500),
      },
    ],
    archived: [SKIPPED, EXPIRED],
    runs: [],
    ...overrides,
  });
}

export const CMO_SPACE: Space = {
  id: "test-cmo-space",
  name: "Example Co · Marketing",
  pageCount: 4,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const pageOf = (
  id: string,
  title: string,
  parentId: string | null,
  position: number,
  role?: PageSummary["role"],
): PageSummary => ({
  id,
  spaceId: CMO_SPACE.id,
  parentId,
  title,
  position,
  revision: 1,
  updatedBy: "bot",
  updatedAt: at(-60),
  ...(role ? { role } : {}),
});

/** The CMO's Space as the API lists it: a section, its Campaign page, Media and an article. */
export const CMO_PAGES: PageSummary[] = [
  pageOf("section-strategy", "Strategy", null, 0, "strategy"),
  pageOf("section-content", "Content", null, 1, "content"),
  pageOf("page-campaign", "Campaign", "section-strategy", 0, "campaign"),
  pageOf("page-media", "Media", "section-content", 0, "media"),
  pageOf("page-article", "Articles/How to write a product brief", "page-media", 0),
];

/** The Campaign page: a post block among its notes. */
export const CAMPAIGN_BODY = [
  "The current campaign.",
  "",
  '```post channel="x" title="Day 2: the brief template" status="approved" id="0123456789abcdef"',
  "Day 2 of launch week: the one-page brief template.",
  "```",
  "",
  "Next: a short thread.",
].join("\n");

type MockFn = ReturnType<typeof vi.fn>;
/** The procedures a CMO Space test mocks. */
export type CmoRpcMock = {
  spaces: Record<"list" | "create" | "rename" | "delete", MockFn>;
  pages: Record<
    "list" | "all" | "search" | "get" | "create" | "update" | "move" | "delete",
    MockFn
  >;
  feed: Record<"get", MockFn>;
  grants: Record<"list" | "revoke", MockFn>;
  connections: Record<"list", MockFn>;
  autopilot: Record<"get", MockFn>;
  marketingSpace: Record<"get", MockFn>;
  items: Record<
    "approve" | "edit" | "markPosted" | "dismiss" | "retry" | "stop" | "postNow" | "takeDown",
    MockFn
  >;
};

export function cmoRpcMock(): CmoRpcMock {
  const fns = <K extends string>(names: readonly K[]) =>
    Object.fromEntries(names.map((name) => [name, vi.fn()])) as Record<K, MockFn>;
  return {
    spaces: fns(["list", "create", "rename", "delete"]),
    pages: fns(["list", "all", "search", "get", "create", "update", "move", "delete"]),
    feed: fns(["get"]),
    grants: fns(["list", "revoke"]),
    connections: fns(["list"]),
    autopilot: fns(["get"]),
    marketingSpace: fns(["get"]),
    items: fns([
      "approve",
      "edit",
      "markPosted",
      "dismiss",
      "retry",
      "stop",
      "postNow",
      "takeDown",
    ]),
  };
}

/** Answers as a current API gives them, for the CMO's Space and its ledger. */
export function answerCmoRpc(rpc: CmoRpcMock): void {
  rpc.spaces.list.mockResolvedValue({ spaces: [CMO_SPACE] });
  rpc.pages.all.mockResolvedValue({ pages: CMO_PAGES });
  rpc.pages.search.mockResolvedValue({ pages: [] });
  rpc.pages.get.mockImplementation(async ({ pageId }: { pageId: string }) => {
    const found = CMO_PAGES.find((page) => page.id === pageId) ?? CMO_PAGES[0];
    return {
      page: { ...found, body: pageId === "page-campaign" ? CAMPAIGN_BODY : "Notes." },
    };
  });
  rpc.feed.get.mockImplementation(async () => feedOf());
  rpc.grants.list.mockResolvedValue({ grants: [] });
  rpc.connections.list.mockResolvedValue({ connections: [], destinations: DESTINATIONS });
  // An API without autopilot: the Feed's card stays hidden, nothing else changes.
  rpc.autopilot.get.mockRejectedValue(new Error("older API"));
  rpc.marketingSpace.get.mockImplementation(async () => spaceOf());
}
