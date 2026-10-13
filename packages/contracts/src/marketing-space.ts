import * as z from "zod";
import { Id, IsoDate } from "./domain.js";
import {
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
  MarketingItemSchema,
  REDDIT_COMMUNITY,
} from "./marketing-items.js";
import { SCHEDULE_SLOT_MAX_LENGTH } from "./schedules.js";
import { PAGE_TITLE_MAX_LENGTH, PageAuthorSchema } from "./spaces.js";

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
