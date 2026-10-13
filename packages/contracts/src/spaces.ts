import * as z from "zod";
import { CmoStructureKeySchema } from "./cmo-space.js";
import { Id, IsoDate } from "./domain.js";

export const SPACES_PER_WORKSPACE_MAX = 20;
/** @deprecated Spaces belong to the workspace, not a bot. */
export const SPACES_PER_BOT_MAX = SPACES_PER_WORKSPACE_MAX;
export const SPACE_NAME_MAX_LENGTH = 48;
export const PAGES_PER_SPACE_MAX = 200;
export const PAGE_TITLE_MAX_LENGTH = 120;
export const PAGE_BODY_MAX_LENGTH = 100_000;
/** How deep pages nest; a root page is depth 1. */
export const PAGE_DEPTH_MAX = 4;
export const PAGE_SEARCH_QUERY_MAX_LENGTH = 200;
/** The most pages one owner search returns. */
export const PAGE_SEARCH_RESULTS_MAX = 50;

/** Who last edited a page: its owner in the app, or the bot through its tools. */
export const PAGE_AUTHORS = ["owner", "bot"] as const;
export const PageAuthorSchema = z.enum(PAGE_AUTHORS);
export type PageAuthor = z.infer<typeof PageAuthorSchema>;

/** Raw space-name input; trimmed. Space names are user content: never logged. */
export const SpaceNameInput = z.string().trim().min(1).max(SPACE_NAME_MAX_LENGTH);
/** Raw page-title input; trimmed. Page titles are user content: never logged. */
export const PageTitleInput = z.string().trim().min(1).max(PAGE_TITLE_MAX_LENGTH);
/** Raw search text; trimmed. Matches titles and bodies. User content: never logged. */
export const PageSearchQueryInput = z.string().trim().min(1).max(PAGE_SEARCH_QUERY_MAX_LENGTH);
/** Markdown page body, kept verbatim. User content: never logged or evented. */
export const PageBodyInput = z.string().max(PAGE_BODY_MAX_LENGTH);

/** Wire space — never carries teamId or userId. */
export const SpaceSchema = z.object({
  id: Id,
  name: z.string(),
  pageCount: z.number().int().min(0),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Space = z.infer<typeof SpaceSchema>;

/**
 * Wire page without its body — never carries teamId. `position` orders siblings
 * under the same parent; `revision` starts at 1 and bumps on every edit.
 */
export const PageSummarySchema = z.object({
  id: Id,
  spaceId: Id,
  parentId: Id.nullable(),
  title: z.string(),
  position: z.number().int().min(0),
  revision: z.number().int().min(1),
  updatedBy: PageAuthorSchema,
  updatedAt: IsoDate,
  /**
   * Set on a CMO Space's sections and fixed pages: their place and title are
   * fixed. Derived from the page's id on every read; never stored.
   */
  role: CmoStructureKeySchema.optional(),
});
export type PageSummary = z.infer<typeof PageSummarySchema>;

export const PageSchema = PageSummarySchema.extend({ body: z.string() });
export type Page = z.infer<typeof PageSchema>;
