import * as z from "zod";
import { Id, IsoDate } from "./domain.js";
import {
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
  MarketingItemChannelSchema,
  MarketingItemSchema,
  REDDIT_COMMUNITY,
} from "./marketing-items.js";
import { SCHEDULE_SLOT_MAX_LENGTH } from "./schedules.js";
import { PAGE_TITLE_MAX_LENGTH, PageAuthorSchema } from "./spaces.js";
import { DayKeySchema, TimeZoneSchema } from "./time-zone.js";

/**
 * The CMO Space's Library beside the Feed's own `feed.get`: post drafts kept
 * on pages, article and video pages not yet bound to an item, the archive,
 * and the slot runs ahead. The server slices every array to its cap.
 */
export const MARKETING_SPACE_DRAFTS_MAX = 100;
export const MARKETING_SPACE_ARTICLES_MAX = 100;
export const MARKETING_SPACE_ARCHIVED_MAX = 50;
export const MARKETING_SPACE_RUNS_MAX = 120;
/** How far ahead runs are listed. */
export const MARKETING_SPACE_RUN_DAYS = 14;
export const ARTICLE_OPENING_MAX_LENGTH = 1500;

/** A post block on a page (`post-fence.ts`) no item has taken up yet. */
export const PageDraftSchema = z.object({
  /** `${pageId}:${fence id, or its index on the page}`. */
  id: z.string().min(1).max(100),
  pageId: Id,
  pageTitle: z.string().max(PAGE_TITLE_MAX_LENGTH),
  channel: z.string().min(1).max(60),
  title: z.string().min(1).max(MARKETING_ITEM_TITLE_MAX_LENGTH),
  body: z.string().min(1).max(MARKETING_ITEM_BODY_MAX_LENGTH),
  community: z.string().regex(REDDIT_COMMUNITY).optional(),
  /** An approved draft code kept from a card. */
  approved: z.boolean(),
  updatedAt: IsoDate,
});
export type PageDraft = z.infer<typeof PageDraftSchema>;

/** An article or video plan page under Media that no item binds yet. */
export const ArticleDraftSchema = z.object({
  pageId: Id,
  title: z.string().max(PAGE_TITLE_MAX_LENGTH),
  kind: z.enum(["article", "video"]),
  /** The page's first characters, for the preview. */
  opening: z.string().max(ARTICLE_OPENING_MAX_LENGTH),
  revision: z.number().int().min(1),
  updatedBy: PageAuthorSchema,
  updatedAt: IsoDate,
});
export type ArticleDraft = z.infer<typeof ArticleDraftSchema>;

/** A slot run ahead, by the slot's id and name. */
export const SlotRunSchema = z.object({
  slot: z.string().max(SCHEDULE_SLOT_MAX_LENGTH),
  name: z.string().max(60),
  at: IsoDate,
});
export type SlotRun = z.infer<typeof SlotRunSchema>;

export const MarketingSpaceSchema = z.object({
  spaceId: Id,
  drafts: z.array(PageDraftSchema).max(MARKETING_SPACE_DRAFTS_MAX),
  articles: z.array(ArticleDraftSchema).max(MARKETING_SPACE_ARTICLES_MAX),
  /** Skipped, expired and outdated items, newest first. */
  archived: z.array(MarketingItemSchema).max(MARKETING_SPACE_ARCHIVED_MAX),
  runs: z.array(SlotRunSchema).max(MARKETING_SPACE_RUNS_MAX),
  /** Set when slot runs are held until the owner picks a plan. */
  runsBlocked: z.enum(["needs_plan"]).optional(),
});
export type MarketingSpace = z.infer<typeof MarketingSpaceSchema>;

const count = z.number().int().min(0);

/** The weeks Results shows, the current one last. */
export const RESULTS_WEEKS = 12;
/** The most items "What worked" lists. */
export const RESULTS_TOP_MAX = 5;
/** The most days the Search and Visits charts cover. */
export const RESULTS_SERIES_DAYS = 90;

/** One Monday-start week: what went out (published or since removed), in total and by channel. */
export const ResultsWeekSchema = z.object({
  /** The week's Monday, in the CMO's own zone. */
  start: DayKeySchema,
  out: count,
  byChannel: z.partialRecord(MarketingItemChannelSchema, count),
});
export type ResultsWeek = z.infer<typeof ResultsWeekSchema>;

/**
 * An item that brought visits, by its latest Google sample (cumulative, never
 * summed). A figure no connected property reads (clicks without Search
 * Console, sessions without Analytics) is null, never 0.
 */
export const ResultsTopItemSchema = z.object({
  itemId: Id,
  title: z.string().max(MARKETING_ITEM_TITLE_MAX_LENGTH),
  channel: MarketingItemChannelSchema,
  clicks: count.nullable(),
  sessions: count.nullable(),
});
export type ResultsTopItem = z.infer<typeof ResultsTopItemSchema>;

/**
 * The owner's own Search Console and Analytics totals for the 7 days to
 * `day`. A figure no connected property reads (clicks and impressions
 * without Search Console, sessions without Analytics) is null, never 0.
 */
export const ResultsDaySchema = z.object({
  day: DayKeySchema,
  clicks: count.nullable(),
  impressions: count.nullable(),
  sessions: count.nullable(),
});
export type ResultsDay = z.infer<typeof ResultsDaySchema>;

/**
 * The CMO Space's Results view: only numbers the ledger and the owner's own
 * analytics hold. Weeks are bucketed in the CMO's slot zone, so they agree
 * with the weekly review.
 */
export const CmoResultsSchema = z.object({
  weeks: z.array(ResultsWeekSchema).length(RESULTS_WEEKS),
  /** Over those weeks: items still live, and items removed. */
  live: count,
  removed: count,
  /** Share of authorized items the owner did not edit, 0..1; null before any were authorized. */
  editFreeRate: z.number().min(0).max(1).nullable(),
  top: z.array(ResultsTopItemSchema).max(RESULTS_TOP_MAX),
  /** Oldest first; absent before any analytics were pulled. */
  series: z.array(ResultsDaySchema).max(RESULTS_SERIES_DAYS).optional(),
});
export type CmoResults = z.infer<typeof CmoResultsSchema>;

/** `timeZone` is the reader's, a fallback only: weeks follow the CMO's slot zone when it has one. */
export const CmoResultsInput = z.object({
  botId: Id,
  timeZone: TimeZoneSchema.optional(),
});
export type CmoResultsInput = z.input<typeof CmoResultsInput>;
