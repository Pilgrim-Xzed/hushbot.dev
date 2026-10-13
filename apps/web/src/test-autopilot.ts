import type {
  AutopilotRow,
  AutopilotView,
  Destination,
  MarketingItem,
  StandingGrant,
} from "@hush/contracts";
import { DESTINATION_BLOG, DESTINATION_X, PROPOSED_ARTICLE, PROPOSED_X } from "./test-marketing";

// Fictional autopilot state for deterministic tests: Example Co, example.com, made-up ids.

/** The clock every autopilot fixture reads against: noon UTC on Monday 12 October 2026. */
export const AUTOPILOT_NOW = new Date("2026-10-12T12:00:00.000Z");

const DESTINATION_X_AUTOPILOT = {
  id: DESTINATION_X.id,
  name: "X",
  connectedAt: "2026-10-03T08:00:00.000Z",
};
const DESTINATION_BLOG_AUTOPILOT = {
  id: DESTINATION_BLOG.id,
  name: DESTINATION_BLOG.name,
  connectedAt: "2026-10-08T08:00:00.000Z",
};
/** A second X account, connected later: the sheet then offers a picker. */
export const DESTINATION_X_SECOND: Destination = {
  id: "conn-x2:me",
  connectionId: "conn-x2",
  provider: "x",
  kind: "social",
  name: "X",
};
/** A blog on a CMS that can't put an article back to draft. */
export const DESTINATION_LOCKED_BLOG: Destination = {
  id: "conn-shop:blog",
  connectionId: "conn-shop",
  provider: "shopify",
  kind: "cms",
  name: "Example shop blog",
};

export const MANDATE_X: StandingGrant = {
  id: "grant-x-autopilot",
  botId: "test-cmo",
  scope: "x_posts",
  destinationId: DESTINATION_X.id,
  cap: 2,
  createdAt: "2026-10-05T09:00:00.000Z",
  expiresAt: "2026-11-04T09:00:00.000Z",
  revokedAt: null,
  holdMinutes: 120,
  minGapMinutes: 180,
  feeCapMillicents: 500_000,
  consentVersion: 1,
};
export const MANDATE_ARTICLES: StandingGrant = {
  id: "grant-articles-autopilot",
  botId: "test-cmo",
  scope: "cms_publish",
  destinationId: DESTINATION_BLOG.id,
  cap: 1,
  createdAt: "2026-10-05T09:00:00.000Z",
  expiresAt: "2026-11-04T09:00:00.000Z",
  revokedAt: null,
  holdMinutes: 240,
  minGapMinutes: 720,
  consentVersion: 1,
};

const ROW_BASE = {
  otherDestinations: 0,
  sentToday: 0,
  queued: 0,
  sent30d: 0,
  removed30d: 0,
  firstPostNeeded: false,
  streak: 0,
};

export const ROW_X_OFF: AutopilotRow = {
  ...ROW_BASE,
  scope: "x_posts",
  state: "off",
  destinations: [DESTINATION_X_AUTOPILOT],
};
export const ROW_ARTICLES_OFF: AutopilotRow = {
  ...ROW_BASE,
  scope: "cms_publish",
  state: "off",
  destinations: [DESTINATION_BLOG_AUTOPILOT],
};
export const ROW_X_ON: AutopilotRow = {
  ...ROW_X_OFF,
  state: "on",
  mandate: MANDATE_X,
  sentToday: 1,
  queued: 1,
  nextAt: "2026-10-12T14:30:00.000Z",
  spentMillicents: 21_000,
  sent30d: 9,
};
export const ROW_ARTICLES_ON: AutopilotRow = {
  ...ROW_ARTICLES_OFF,
  state: "on",
  mandate: MANDATE_ARTICLES,
};

const SETTINGS = {
  quietFrom: 1260,
  quietTo: 480,
  timeZone: "UTC",
  discloseAi: false,
  version: 0,
};

/** Autopilot as a new CMO has it: off, both channels connected. */
export const AUTOPILOT_OFF: AutopilotView = {
  settings: SETTINGS,
  rows: [ROW_X_OFF, ROW_ARTICLES_OFF],
  blocked: [],
};
/** Both channels on, one X post queued. */
export const AUTOPILOT_ON: AutopilotView = {
  settings: { ...SETTINGS, version: 3 },
  rows: [ROW_X_ON, ROW_ARTICLES_ON],
  blocked: [],
};
/** The owner paused the whole bot. */
export const AUTOPILOT_PAUSED: AutopilotView = {
  ...AUTOPILOT_ON,
  settings: { ...AUTOPILOT_ON.settings, pausedAt: "2026-10-12T10:00:00.000Z" },
  rows: [
    { ...ROW_X_ON, state: "paused" },
    { ...ROW_ARTICLES_ON, state: "paused" },
  ],
};

/** An X post autopilot queued: it goes out at 14:30 unless the owner stops it. */
export const QUEUED_X: MarketingItem = {
  ...PROPOSED_X,
  id: "item-queued-x",
  status: "scheduled",
  title: "Proof before promises",
  body: "Proof beats promises. Put the evidence next to every claim.",
  grantId: MANDATE_X.id,
  scheduledFor: "2026-10-12T14:30:00.000Z",
  createdAt: "2026-10-12T11:00:00.000Z",
  updatedAt: "2026-10-12T11:00:00.000Z",
};
/** A live article autopilot queued at the blog. */
export const QUEUED_ARTICLE: MarketingItem = {
  ...PROPOSED_ARTICLE,
  id: "item-queued-article",
  status: "scheduled",
  grantId: MANDATE_ARTICLES.id,
  proposedHash: "c".repeat(64),
  scheduledFor: "2026-10-12T17:00:00.000Z",
  createdAt: "2026-10-12T11:00:00.000Z",
  updatedAt: "2026-10-12T11:00:00.000Z",
};
/** A single X post autopilot sent. */
export const SHIPPED_AUTOPILOT_X: MarketingItem = {
  ...QUEUED_X,
  id: "item-shipped-autopilot",
  title: "Evidence wins",
  status: "published",
  remoteId: "1234567892",
  publishedAt: "2026-10-12T09:00:00.000Z",
  scheduledFor: undefined,
  chargedMillicents: 1_500,
};
/** A three-post X thread autopilot sent, every reply id kept. */
export const SHIPPED_AUTOPILOT_THREAD: MarketingItem = {
  ...PROPOSED_X,
  id: "item-shipped-thread",
  title: "Why one brief, the thread",
  status: "published",
  grantId: MANDATE_X.id,
  remoteId: "1234567893",
  remoteParts: ["1234567894", "1234567895"],
  publishedAt: "2026-10-11T09:00:00.000Z",
  chargedMillicents: 23_000,
};
/** An article the owner published on the blog. */
export const SHIPPED_ARTICLE: MarketingItem = {
  ...PROPOSED_ARTICLE,
  id: "item-shipped-article",
  status: "published",
  remoteId: "481",
  url: "https://example.com/blog/one-page-launch",
  approvedAt: "2026-10-11T08:00:00.000Z",
  publishedAt: "2026-10-11T08:05:00.000Z",
};
