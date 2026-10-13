import type {
  Connection,
  Destination,
  MarketingBlock,
  MarketingFeed,
  MarketingItem,
  StandingGrant,
} from "@hush/contracts";

// Fictional content for deterministic rendering and interaction tests.
export const MARKETING_BRIEF: MarketingBlock = {
  kind: "marketing",
  id: "brief-card",
  version: 1,
  card: {
    type: "brief",
    product: "Morrow",
    audience: "Small product teams",
    promise: "Keep launch work in one place.",
    voice: "Clear and practical",
    facts: [{ claim: "One shared brief", evidence: "Owner supplied product description" }],
    constraints: ["No paid spend"],
    assumptions: ["Teams want a simpler review process"],
  },
};
export const MARKETING_PLAN: MarketingBlock = {
  kind: "marketing",
  id: "plan-card",
  version: 2,
  card: {
    type: "plan",
    objective: "Test demand for a simpler launch workflow",
    channels: [
      {
        id: "linkedin",
        label: "LinkedIn",
        rationale: "Talk to product teams",
        deliverable: "One launch post",
      },
      {
        id: "article",
        label: "Article",
        rationale: "Explain the workflow",
        deliverable: "One practical guide",
      },
    ],
    metric: "Owner supplied trial starts",
    budget: "Two drafts, no external spend",
  },
};
export const MARKETING_DRAFTS: MarketingBlock = {
  kind: "marketing",
  id: "draft-card",
  version: 3,
  card: {
    type: "drafts",
    objective: "Introduce the shared launch brief",
    drafts: [
      {
        id: "post",
        channel: "LinkedIn",
        title: "Launch post",
        body: "Launch from one shared brief.",
        evidence: "Owner supplied description",
      },
      {
        id: "guide",
        channel: "Article",
        title: "Launch guide",
        body: "Start with the audience and one goal.",
      },
    ],
  },
};
export const MARKETING_RESULTS: MarketingBlock = {
  kind: "marketing",
  id: "results-card",
  version: 1,
  card: {
    type: "results",
    period: "Week one",
    source: "Owner supplied aggregate totals",
    metrics: [{ label: "Trial starts", value: "24", baseline: "18" }],
    learning: "Trial starts increased; causality is unverified.",
    nextExperiment: "Test a clearer product headline.",
  },
};
export const MARKETING_PUBLISH: MarketingBlock = {
  kind: "marketing",
  id: "publish-card",
  version: 4,
  card: {
    type: "publish",
    objective: "Announce the shared launch brief",
    items: [
      {
        id: "x-post",
        kind: "post",
        channel: "x",
        title: "Launch post",
        body: "One brief, one launch. Morrow keeps launch work in one place.",
        path: "handoff",
      },
      {
        id: "reddit-reply",
        kind: "reply",
        channel: "reddit",
        title: "Reply in r/sample",
        body: "We built a shared brief for exactly this. Happy to share what worked.",
        rule: "No self-promotion in the first line.",
        path: "browser",
        estimateCents: 0,
      },
    ],
  },
};
export const MARKETING_FIXES: MarketingBlock = {
  kind: "marketing",
  id: "fixes-card",
  version: 1,
  card: {
    type: "fixes",
    objective: "Make the pricing page findable",
    fixes: [
      {
        id: "pricing-title",
        url: "https://example.com/pricing",
        kind: "title",
        before: "Pricing",
        after: "Morrow pricing: plans for small product teams",
        why: "The title names the product and the audience.",
        path: "cms",
      },
      {
        id: "pricing-meta",
        url: "https://example.com/pricing",
        kind: "meta",
        before: "Our plans.",
        after: "Compare Morrow plans. Start free, upgrade when the team grows.",
        why: "A longer description with the promise.",
        path: "manual",
      },
    ],
  },
};

const ITEM_BASE = {
  botId: "test-cmo",
  bodyHash: "a".repeat(64),
  checks: [] as MarketingItem["checks"],
  metrics: [] as MarketingItem["metrics"],
  version: 1,
  createdAt: "2026-10-10T08:00:00.000Z",
  updatedAt: "2026-10-10T08:00:00.000Z",
};

/** Ledger rows for the Feed: two waiting by hand, two shipped. */
export const FEED_WAITING: MarketingItem[] = [
  {
    ...ITEM_BASE,
    id: "item-x",
    kind: "post",
    channel: "x",
    status: "waiting",
    path: "handoff",
    title: "Launch post",
    body: "One brief, one launch.",
    blockId: "publish-card",
  },
  {
    ...ITEM_BASE,
    id: "item-reddit",
    kind: "reply",
    channel: "reddit",
    status: "waiting",
    path: "handoff",
    title: "Reply in r/sample",
    body: "We built a shared brief for exactly this.",
    rule: "No self-promotion in the first line.",
  },
];
export const FEED_SHIPPED: MarketingItem[] = [
  {
    ...ITEM_BASE,
    id: "item-hn",
    kind: "post",
    channel: "hacker_news",
    status: "published",
    path: "handoff",
    title: "Show HN: Morrow",
    body: "Show HN: Morrow, a shared launch brief",
    remoteId: "12345",
    publishedAt: "2026-10-09T09:00:00.000Z",
    checks: [
      { at: "2026-10-10T09:00:00.000Z", state: "live" },
      { at: "2026-10-16T09:00:00.000Z", state: "removed" },
    ],
    metrics: [
      { at: "2026-10-10T09:00:00.000Z", source: "hn", values: { points: 12, comments: 3 } },
    ],
    version: 3,
  },
  {
    ...ITEM_BASE,
    id: "item-site",
    kind: "fix",
    channel: "site",
    status: "failed",
    path: "handoff",
    title: "Title on /pricing",
    body: "title on https://example.com/pricing: Pricing → Morrow pricing",
    url: "https://example.com/pricing",
    version: 2,
  },
];
export const FEED: MarketingFeed = {
  waiting: FEED_WAITING,
  shipped: FEED_SHIPPED,
  runsToday: 3,
  runsCap: 40,
  editFreeRate: 0.75,
};

/** Verified sign-ins of the test CMO: an X account and a self-hosted WordPress site. */
export const CONNECTION_X: Connection = {
  id: "conn-x",
  botId: "test-cmo",
  provider: "x",
  kind: "oauth",
  status: "connected",
  scopes: ["tweet.write", "tweet.read", "users.read", "offline.access"],
  createdAt: "2026-10-09T08:00:00.000Z",
  lastVerifiedAt: "2026-10-10T08:00:00.000Z",
  revokedAt: null,
};
export const CONNECTION_WORDPRESS: Connection = {
  id: "conn-wp",
  botId: "test-cmo",
  provider: "wordpress",
  kind: "token",
  status: "connected",
  scopes: [],
  createdAt: "2026-10-08T08:00:00.000Z",
  lastVerifiedAt: null,
  revokedAt: null,
};
export const CONNECTION_LINKEDIN_EXPIRED: Connection = {
  id: "conn-li",
  botId: "test-cmo",
  provider: "linkedin",
  kind: "oauth",
  status: "expired",
  scopes: ["w_member_social"],
  expiresAt: "2026-10-01T08:00:00.000Z",
  createdAt: "2026-08-02T08:00:00.000Z",
  lastVerifiedAt: "2026-09-30T08:00:00.000Z",
  revokedAt: null,
};
export const DESTINATION_X: Destination = {
  id: "conn-x:me",
  connectionId: "conn-x",
  provider: "x",
  kind: "social",
  name: "X account",
};
export const DESTINATION_BLOG: Destination = {
  id: "conn-wp:site",
  connectionId: "conn-wp",
  provider: "wordpress",
  kind: "cms",
  name: "Morrow blog",
  fields: [
    { id: "title", type: "text" },
    { id: "content", type: "html" },
  ],
};
export const CONNECTIONS: Connection[] = [CONNECTION_X, CONNECTION_WORDPRESS];
export const DESTINATIONS: Destination[] = [DESTINATION_X, DESTINATION_BLOG];

/** A publish card with an article the CMO proposes for the connected blog, and a post for X. */
export const MARKETING_PUBLISH_CMS: MarketingBlock = {
  kind: "marketing",
  id: "publish-cms-card",
  version: 2,
  card: {
    type: "publish",
    objective: "Explain the shared launch brief",
    items: [
      {
        id: "guide",
        kind: "article",
        channel: "cms",
        title: "Launch guide",
        body: "Start with the audience and one goal.",
        path: "api",
        destinationId: "conn-wp:site",
      },
      {
        id: "x-post",
        kind: "post",
        channel: "x",
        title: "Launch post",
        body: "One brief, one launch.",
        path: "handoff",
      },
    ],
  },
};

/** Ledger rows an adapter carries: one on its way, one that failed, one with a receipt. */
export const FEED_DELIVERING: MarketingItem = {
  ...ITEM_BASE,
  id: "item-delivering",
  kind: "post",
  channel: "x",
  status: "delivering",
  path: "api",
  destinationId: "conn-x:me",
  title: "Launch thread",
  body: "One brief, one launch.",
};
export const FEED_FAILED_API: MarketingItem = {
  ...ITEM_BASE,
  id: "item-failed",
  kind: "article",
  channel: "cms",
  status: "failed",
  path: "api",
  destinationId: "conn-wp:site",
  title: "Launch guide",
  body: "Start with the audience and one goal.",
  failure: "rate_limit",
  version: 2,
};
export const FEED_PUBLISHED_API: MarketingItem = {
  ...ITEM_BASE,
  id: "item-published",
  kind: "post",
  channel: "x",
  status: "published",
  path: "api",
  destinationId: "conn-x:me",
  title: "Launch post",
  body: "One brief, one launch.",
  remoteId: "1234567890",
  publishedAt: "2026-10-10T09:00:00.000Z",
  checks: [{ at: "2026-10-10T10:00:00.000Z", state: "live" }],
  version: 3,
};
export const GRANT_DRAFTS: StandingGrant = {
  id: "grant-drafts",
  botId: "test-cmo",
  scope: "cms_drafts",
  destinationId: "conn-wp:site",
  cap: 5,
  createdAt: "2026-10-10T08:00:00.000Z",
  expiresAt: "2026-11-09T08:00:00.000Z",
  revokedAt: null,
  usedToday: 2,
};

/*
 * The Feed as a current API sends it: the brand the previews show, proposals
 * one tap sends, copy the owner posts, what is going out, and a thread whose
 * second post failed. Placeholder names and domains only.
 */
export const FEED_BRAND = { product: "Example Co", siteUrl: "https://example.com" };

const LONG_X = [
  "Most launch plans die in a doc nobody opens twice. We kept ours in one shared brief instead, and every channel drew from it: the post, the page, the reply.",
  "Three things changed. Reviews took minutes, not days. Nobody rewrote the promise per channel. And the team could see what was waiting on whom, at a glance.",
  "If your launch lives in six tabs, start with one page: who it is for, what it promises, and the proof. https://example.com/brief",
].join("\n\n");

export const PROPOSED_X: MarketingItem = {
  ...ITEM_BASE,
  id: "item-proposed-x",
  kind: "post",
  channel: "x",
  status: "proposed",
  path: "api",
  destinationId: "conn-x:me",
  title: "Why one brief",
  body: LONG_X,
  proposedHash: "a".repeat(64),
  createdAt: "2026-10-12T07:00:00.000Z",
  updatedAt: "2026-10-12T07:00:00.000Z",
};
export const PROPOSED_LINKEDIN: MarketingItem = {
  ...ITEM_BASE,
  id: "item-proposed-li",
  kind: "post",
  channel: "linkedin",
  status: "proposed",
  path: "api",
  destinationId: "conn-li:me",
  title: "Launch notes",
  body: "We shipped our launch from one shared brief this quarter.\nEvery channel drew from the same promise, so reviews took minutes.\nHere is what we would keep, and what we would cut next time, in five short lessons for small product teams who launch often and want less busywork.\n\n1. Write the promise first.\n2. Keep proof next to every claim.",
  createdAt: "2026-10-12T06:30:00.000Z",
};
export const PROPOSED_ARTICLE: MarketingItem = {
  ...ITEM_BASE,
  id: "item-proposed-article",
  kind: "article",
  channel: "cms",
  status: "proposed",
  path: "api",
  destinationId: "conn-wp:site",
  title: "How to plan a launch on one page",
  body: "# How to plan a launch on one page\n\nA launch plan should fit on one page. Start with the audience and one promise, then the proof.\n\nEverything else hangs off that page.",
  pageId: "page-article",
  revision: 3,
  createdAt: "2026-10-12T05:00:00.000Z",
};
export const WAITING_REDDIT_POST: MarketingItem = {
  ...ITEM_BASE,
  id: "item-reddit-post",
  kind: "post",
  channel: "reddit",
  status: "waiting",
  path: "handoff",
  community: "r/SaaS",
  title: "How we cut launch reviews to minutes",
  body: "I work on Example Co. We moved our launch into one shared brief and reviews dropped from days to minutes. Happy to share the template we use.",
  rule: "Self-promotion only in the weekly thread or with disclosure.",
  createdAt: "2026-10-12T04:00:00.000Z",
};
export const WAITING_REDDIT_COMMENT: MarketingItem = {
  ...ITEM_BASE,
  id: "item-reddit-comment",
  kind: "comment",
  channel: "reddit",
  status: "waiting",
  path: "handoff",
  community: "r/startups",
  inReplyTo: "abc123",
  title: "Answer on launch checklists",
  body: "I work on Example Co. What helped us most was one page per launch with the promise at the top.",
  rule: "No links in the first comment.",
  createdAt: "2026-10-12T03:00:00.000Z",
};
export const GOING_OUT_X: MarketingItem = {
  ...ITEM_BASE,
  id: "item-going-x",
  kind: "post",
  channel: "x",
  status: "scheduled",
  path: "api",
  destinationId: "conn-x:me",
  title: "Proof over promises",
  body: "Proof beats promises. Put the evidence next to every claim.",
  scheduledFor: "2026-10-12T15:30:00.000Z",
  approvedAt: "2026-10-12T08:00:00.000Z",
};
export const SHIPPED_THREAD_INCOMPLETE: MarketingItem = {
  ...ITEM_BASE,
  id: "item-thread-partial",
  kind: "post",
  channel: "x",
  status: "published",
  path: "api",
  destinationId: "conn-x:me",
  title: "Launch thread",
  body: LONG_X,
  remoteId: "1234567891",
  publishedAt: "2026-10-11T10:00:00.000Z",
  failure: "provider",
  approvedAt: "2026-10-11T09:58:00.000Z",
  checks: [{ at: "2026-10-12T10:00:00.000Z", state: "live" }],
  metrics: [{ at: "2026-10-12T10:00:00.000Z", source: "x", values: { views: 1204, likes: 31 } }],
};
export const DESTINATION_LINKEDIN: Destination = {
  id: "conn-li:me",
  connectionId: "conn-li",
  provider: "linkedin",
  kind: "social",
  name: "LinkedIn profile",
};
export const FEED_NOW: MarketingFeed = {
  waiting: [WAITING_REDDIT_POST, WAITING_REDDIT_COMMENT, GOING_OUT_X],
  shipped: [SHIPPED_THREAD_INCOMPLETE, ...FEED_SHIPPED],
  runsToday: 5,
  runsCap: 40,
  editFreeRate: 0.86,
  needsYou: [
    PROPOSED_X,
    PROPOSED_LINKEDIN,
    PROPOSED_ARTICLE,
    WAITING_REDDIT_POST,
    WAITING_REDDIT_COMMENT,
  ],
  goingOut: [GOING_OUT_X],
  brand: FEED_BRAND,
};
