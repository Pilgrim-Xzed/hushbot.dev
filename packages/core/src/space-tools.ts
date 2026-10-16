import type { CmoHoldingRole, Limit } from "@hush/contracts";
import {
  CMO_HOLDING_ROLES,
  isCmoSectionKey,
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_QUERY_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  PageBodyInput,
  PageTitleInput,
  pageReferenceLink,
  SPACES_PER_WORKSPACE_MAX,
  SpaceNameInput,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import { isBrowserActivityOwnedPage } from "./browser-activity.js";
import type { ChatDeps } from "./chat.js";
import { ensureCmoStructures, findRolePage } from "./cmo-space.js";
import { cmoCanonicalTitle, cmoKeyOf, holdingRoleOf, isCmoSpace } from "./cmo-structure.js";
import type { Page } from "./domain.js";
import { LimitReachedError } from "./errors.js";
import { replaceSection } from "./jobs/page-sections.js";
import { markMarketingItemsStale } from "./marketing-items.js";
import {
  addPage,
  addSpace,
  announceSpaceChange,
  editPage,
  PageConflictError,
  PageFixedError,
  PageNotFoundError,
  requireWorkspace,
  SpaceNotFoundError,
} from "./spaces.js";

/** page_write, page_section_write and space_create calls one run may make. */
export const SPACE_WRITES_PER_RUN_MAX = 25;
/** The H2 line page_section_write replaces under, such as "## Checkpoint". */
export const SECTION_HEADING_MAX_LENGTH = 80;
export const SECTION_LINES_MAX = 40;
export const SECTION_LINE_MAX_LENGTH = 400;
const LIST_OUTPUT_CHARS = 8_000;
const READ_OUTPUT_CHARS = 20_000;
const SNIPPET_CHARS = 160;
/** How much of a snippet comes before the match. */
const SNIPPET_LEAD_CHARS = 60;

const id = z.string().min(1).max(64);
const singleLine = (value: string) => !/[\r\n]/.test(value);

const SPACE_TOOL_SCHEMAS = {
  spaces_list: z.object({}),
  pages_search: z.object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(PAGE_SEARCH_QUERY_MAX_LENGTH)
      .describe("Text to find in page titles and bodies; case is ignored"),
    limit: z.number().int().min(1).max(20).default(8),
  }),
  page_read: z.object({ pageId: id.describe("A page id from spaces_list or pages_search") }),
  page_write: z.object({
    pageId: id.optional().describe("The page to rewrite; omit it to create a page"),
    spaceId: id.optional().describe("The space a new page goes in"),
    parentId: id
      .optional()
      .describe(
        "The page a new page goes under. In a product Space, a page inside one that holds pages; outside one, omit it for the top level.",
      ),
    under: z
      .enum(CMO_HOLDING_ROLES)
      .optional()
      .describe(
        "Product Space only: where a new page goes. media for articles and video plans, campaign for plans and notes, social or communities for drafts, or search, geo, fixes, creators, competitors, experiments.",
      ),
    title: PageTitleInput.optional().describe("Required for a new page; renames an existing one"),
    body: PageBodyInput.describe("The page's whole markdown text; replaces what is there"),
    revision: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "Revision from page_read. Required when updating a product template page; stale revisions are refused.",
      ),
  }),
  page_section_write: z.object({
    pageId: id.describe("The page to update"),
    heading: z
      .string()
      .trim()
      .max(SECTION_HEADING_MAX_LENGTH)
      .refine(
        (heading) => heading.startsWith("## ") && singleLine(heading) && heading.length > 3,
        'heading must be one H2 line such as "## Checkpoint"',
      )
      .describe('The section\'s H2 line exactly as the page has it, such as "## Checkpoint"'),
    lines: z
      .array(
        z
          .string()
          .max(SECTION_LINE_MAX_LENGTH)
          .refine(singleLine, "a line may not contain a line break"),
      )
      .max(SECTION_LINES_MAX)
      .describe(
        "The section's new lines in order; an empty list leaves the heading with nothing under it",
      ),
    revision: z
      .number()
      .int()
      .min(1)
      .describe("The page's current revision from the digest or page_read; a stale one is refused"),
  }),
  space_create: z.object({ name: SpaceNameInput.describe("A short name for the space") }),
} as const;

export type SpaceToolName = keyof typeof SPACE_TOOL_SCHEMAS;

export function isSpaceToolName(name: string): name is SpaceToolName {
  return Object.hasOwn(SPACE_TOOL_SCHEMAS, name);
}

/** One run's use of the space tools: whose spaces, and how many writes so far. */
export interface SpaceToolRun {
  botId: string;
  runId: string;
  /** page_write, page_section_write and space_create calls made, capped at SPACE_WRITES_PER_RUN_MAX. */
  writes: number;
  /** Successful existing-page writes in this run, for server-owned setup receipts. */
  savedPages?: Map<string, number>;
  /** Undefined: shared library. Null: unavailable template workspace. Otherwise scoped to this product. */
  templateSpaceId?: string | null;
}

/**
 * The tools every bot gets for its workspace Spaces, computer or not. Pages are shared
 * with the owner, who edits them too.
 */
export function spaceToolDefs(): AgentToolDef[] {
  return [
    {
      name: "spaces_list",
      description:
        "List your workspace spaces and pages as an indented outline, with title links to share and ids for subsequent tools. Spaces hold the markdown pages your owner and all their bots share.",
      inputSchema: SPACE_TOOL_SCHEMAS.spaces_list,
    },
    {
      name: "pages_search",
      description:
        "Search the titles and text of workspace pages, ignoring case. Returns title links to share, page ids for tools and short snippets; read a whole page with page_read.",
      inputSchema: SPACE_TOOL_SCHEMAS.pages_search,
    },
    {
      name: "page_read",
      description:
        "Read one page: its clickable title, revision, last editor and markdown. Use the supplied title link when referring your owner to the document; keep ids in tool arguments.",
      inputSchema: SPACE_TOOL_SCHEMAS.page_read,
    },
    {
      name: "page_write",
      description: `Write a markdown page. With pageId, replace that page's text (and its title, if given). Without pageId, create a page in spaceId, under parentId if given; it needs a title. Pages nest at most ${PAGE_DEPTH_MAX} deep. In a product Space, new pages go inside its fixed pages: give under. A successful save returns a clickable title to share; the separate tool reference is for subsequent calls, not user-facing prose.`,
      inputSchema: SPACE_TOOL_SCHEMAS.page_write,
    },
    {
      name: "page_section_write",
      description: `Replace the lines under one H2 heading of a page (for example Campaign ## Checkpoint) in one step, keeping the rest of the page as it is; a heading the page lacks is added at the end. Pass the page's current revision from the digest or page_read; a stale revision fails. Up to ${SECTION_LINES_MAX} lines of ${SECTION_LINE_MAX_LENGTH} characters. A successful save returns the same title link and new revision as page_write.`,
      inputSchema: SPACE_TOOL_SCHEMAS.page_section_write,
    },
    {
      name: "space_create",
      description:
        "Create a space for related pages and return its id. Prefer an existing space when one fits.",
      inputSchema: SPACE_TOOL_SCHEMAS.space_create,
    },
  ];
}

function text(value: string): AgentToolResult {
  return { parts: [{ type: "text", text: value }] };
}

function failure(message: string): AgentToolResult {
  return { parts: [{ type: "text", text: message }], isError: true };
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n(Clipped: ${value.length - max} more characters not shown.)`;
}

/** What a product Space's section or fixed page carries on its outline line. */
function structureTag(page: Page): string {
  const key = cmoKeyOf(page);
  if (!key) return "";
  if (isCmoSectionKey(key)) return " — section";
  return (CMO_HOLDING_ROLES as readonly string[]).includes(key)
    ? ` [${key}, holds pages]`
    : ` [${key}]`;
}

const SECTION_WRITE = "Sections only hold pages. Write in one of their pages.";
const FIXED_TITLE = "That page's title is fixed. Leave title out.";
const NOT_IN_SECTIONS =
  "New pages go inside your product Space's sections. Give under: media, campaign, social, communities, search, geo, fixes, creators, competitors or experiments.";
const SECTION_TOO_LONG =
  "Those lines would make the page too long. Shorten them or the page first.";
const WRITE_TOOLS: ReadonlySet<SpaceToolName> = new Set([
  "page_write",
  "page_section_write",
  "space_create",
]);

/** The page by id as the run sees it: a template run sees its product Space alone. */
async function findScopedPage(
  deps: Pick<ChatDeps, "repos">,
  run: SpaceToolRun,
  teamId: string,
  pageId: string,
): Promise<Page | null> {
  const page = await deps.repos.pages.findById(teamId, pageId);
  if (!page || (run.templateSpaceId && page.spaceId !== run.templateSpaceId)) return null;
  return page;
}

/**
 * Why `tool` may not rewrite an existing page, or null when it may: the browser
 * journal has its own tools, and a section holds pages, not text.
 */
function rewriteRefusal(page: Page, tool: SpaceToolName): string | null {
  if (isBrowserActivityOwnedPage(page.spaceId, page.id))
    return `Use browser_activity_list, browser_activity_begin and browser_activity_record to maintain this journal. ${tool} cannot rewrite action history.`;
  const key = cmoKeyOf(page);
  return key && isCmoSectionKey(key) ? SECTION_WRITE : null;
}

/**
 * What follows a saved rewrite of an existing page: in a product Space a proposal
 * bound to the page follows it (its title too, when it was the page's) or goes
 * stale; the space announces; the run keeps its receipt; the bot reads the title
 * link and the new revision.
 */
async function savedPage(
  deps: Pick<ChatDeps, "repos" | "events" | "now">,
  run: SpaceToolRun,
  userId: string,
  page: Page,
  previousTitle: string,
): Promise<AgentToolResult> {
  if (run.templateSpaceId) {
    await markMarketingItemsStale(
      { repos: deps.repos, now: deps.now },
      run.botId,
      page,
      previousTitle,
    );
  }
  await announceSpaceChange(deps, userId, page.spaceId);
  run.savedPages?.set(page.id, page.revision);
  return text(
    `Saved ${pageReferenceLink(page)}.\nTool reference: Saved page ${page.id} (revision ${page.revision}).`,
  );
}

/** A space's pages depth-first in position order; a root page is depth 1. */
function outline(pages: readonly Page[]): { page: Page; depth: number }[] {
  const children = new Map<string | null, Page[]>();
  for (const page of pages) {
    children.set(page.parentId, [...(children.get(page.parentId) ?? []), page]);
  }
  const rows: { page: Page; depth: number }[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const page of children.get(parentId) ?? []) {
      rows.push({ page, depth });
      visit(page.id, depth + 1);
    }
  };
  visit(null, 1);
  return rows;
}

/** A single line of the body around the first match of `query`. */
function snippet(body: string, query: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "(empty)";
  const match = flat.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, match - SNIPPET_LEAD_CHARS);
  const end = Math.min(flat.length, start + SNIPPET_CHARS);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

const LIMIT_FAILURES: Record<Limit, string> = {
  sessions: "Task session limit reached.",
  schedules: "Limit reached.",
  spaces: `You already have ${SPACES_PER_WORKSPACE_MAX} spaces, the most allowed.`,
  pages: `That space is full: it holds ${PAGES_PER_SPACE_MAX} pages.`,
  depth: `Pages nest at most ${PAGE_DEPTH_MAX} deep.`,
  rules: "Limit reached.",
};

/** What the bot reads when a call fails: fixed text, never the error's own, which could quote a page. */
function failureText(error: unknown): string {
  if (error instanceof SpaceNotFoundError) return "Space not found.";
  if (error instanceof PageNotFoundError) return "Page not found.";
  if (error instanceof PageConflictError) {
    return "The page changed while you were writing it. Read it again, then write.";
  }
  if (error instanceof LimitReachedError) return LIMIT_FAILURES[error.limit];
  if (error instanceof PageFixedError) return FIXED_TITLE;
  return "Your spaces are unavailable right now. Try again later.";
}

/**
 * Validates input and runs one space tool for the run's bot; never throws.
 * Other workspaces' ids behave as not found. A write announces `space.changed` with
 * the space id alone: page text never reaches an event.
 */
export async function executeSpaceTool(
  deps: Pick<ChatDeps, "repos" | "events" | "now" | "locks">,
  run: SpaceToolRun,
  name: SpaceToolName,
  input: unknown,
): Promise<AgentToolResult> {
  const parsed = SPACE_TOOL_SCHEMAS[name].safeParse(input ?? {});
  if (!parsed.success) {
    return failure(`Invalid ${name} input: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
  }
  if (run.templateSpaceId === null)
    return failure(
      "Your product workspace is unavailable. Ask your owner to retry template setup or restore the workspace.",
    );
  if (run.templateSpaceId && name === "space_create")
    return failure("Use your existing product workspace. Do not create another space.");
  if (WRITE_TOOLS.has(name)) {
    // Counted before the first await, so parallel calls cannot slip past the cap.
    if (run.writes >= SPACE_WRITES_PER_RUN_MAX) {
      return failure("Too many page writes in one run.");
    }
    run.writes += 1;
  }
  const { botId } = run;
  try {
    const bot = await deps.repos.bots.findById(botId);
    if (!bot) return failure("Your spaces are unavailable right now. Try again later.");
    const team = await requireWorkspace(deps, bot.userId);
    const teamId = team.id;
    // Every bot in this owned workspace sees the shared-library refresh. No page content is evented.
    const changed = (spaceId: string) => announceSpaceChange(deps, bot.userId, spaceId);
    switch (name) {
      case "spaces_list": {
        const spaces = (await deps.repos.spaces.listByTeamId(teamId)).filter(
          (space) => !run.templateSpaceId || space.id === run.templateSpaceId,
        );
        if (spaces.length === 0) {
          return text("You have no spaces yet. Create one with space_create.");
        }
        const lines: string[] = [];
        for (const space of spaces) {
          lines.push(`Space "${space.name}" (id ${space.id})`);
          const rows = outline(await deps.repos.pages.listBySpace(teamId, space.id));
          if (rows.length === 0) lines.push("  (no pages)");
          for (const { page, depth } of rows) {
            lines.push(
              `${"  ".repeat(depth)}- ${pageReferenceLink(page)} (id ${page.id})${structureTag(page)}`,
            );
          }
        }
        return text(clip(lines.join("\n"), LIST_OUTPUT_CHARS));
      }
      case "pages_search": {
        const { query, limit } = parsed.data as z.infer<typeof SPACE_TOOL_SCHEMAS.pages_search>;
        const pages = run.templateSpaceId
          ? (await deps.repos.pages.listBySpace(teamId, run.templateSpaceId))
              .filter((page) =>
                `${page.title}\n${page.body}`.toLowerCase().includes(query.toLowerCase()),
              )
              .sort(
                (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id),
              )
              .slice(0, limit)
          : await deps.repos.pages.searchByTeamId(teamId, query, limit);
        if (pages.length === 0) return text("No pages match.");
        const spaces = new Map(
          (await deps.repos.spaces.listByTeamId(teamId)).map((space) => [space.id, space.name]),
        );
        return text(
          pages
            .map(
              (page) =>
                `- ${pageReferenceLink(page)} (id ${page.id}) in "${spaces.get(page.spaceId) ?? ""}"\n  ${snippet(page.body, query)}`,
            )
            .join("\n"),
        );
      }
      case "page_read": {
        const { pageId } = parsed.data as z.infer<typeof SPACE_TOOL_SCHEMAS.page_read>;
        const page = await findScopedPage(deps, run, teamId, pageId);
        if (!page) return failure("Page not found.");
        const editor = page.updatedBy === "bot" ? "a workspace bot" : "your owner";
        return text(
          [
            `Document: ${pageReferenceLink(page)}`,
            `Tool reference: Page ${page.id} in space ${page.spaceId}, revision ${page.revision}, last edited by ${editor}.`,
            "---",
            page.body.length > 0 ? clip(page.body, READ_OUTPUT_CHARS) : "(empty)",
          ].join("\n"),
        );
      }
      case "page_write": {
        const { pageId, spaceId, parentId, under, title, body, revision } = parsed.data as z.infer<
          typeof SPACE_TOOL_SCHEMAS.page_write
        >;
        if (pageId) {
          // Read first, on every run: a section holds no text and a fixed page
          // keeps its title. On a template run the write must also name the
          // revision, so on success this is the page as it stood just before.
          const before = await findScopedPage(deps, run, teamId, pageId);
          if (!before) return failure("Page not found.");
          const refusal = rewriteRefusal(before, name);
          if (refusal) return failure(refusal);
          if (cmoKeyOf(before) && title !== undefined && title !== before.title)
            return failure(FIXED_TITLE);
          if (run.templateSpaceId && revision === undefined)
            return failure("Read the product page first, then include its revision when writing.");
          // Template writes require the revision just read, protecting owner edits.
          // Ordinary bots retain their existing optional revision behavior.
          const page = await editPage(deps, teamId, {
            pageId,
            body,
            ...(title === undefined ? {} : { title }),
            author: "bot",
            ...(revision === undefined ? {} : { revision }),
          });
          return savedPage(deps, run, bot.userId, page, before.title);
        }
        // A template run writes in its own Space, named or not.
        const target = run.templateSpaceId ?? spaceId;
        if (!target) return failure("Give spaceId to create a page, or pageId to rewrite one.");
        if (run.templateSpaceId && spaceId && spaceId !== run.templateSpaceId)
          return failure("Space not found.");
        if (title === undefined) return failure("A new page needs a title.");
        let pages = await deps.repos.pages.listBySpace(teamId, target);
        if (!run.templateSpaceId && !isCmoSpace(target, pages)) {
          if (under) return failure("under is only for a product Space.");
          const page = await addPage(deps, teamId, {
            spaceId: target,
            parentId: parentId ?? null,
            title,
            body,
            author: "bot",
          });
          await changed(page.spaceId);
          return text(
            `Created ${pageReferenceLink(page)}.\nTool reference: Created page ${page.id} in space ${page.spaceId}, revision ${page.revision}.`,
          );
        }
        // A product Space: every new page goes inside a fixed page that holds pages.
        let holder: CmoHoldingRole | null = null;
        let parent: string | null = null;
        if (under) {
          let fixed = findRolePage(pages, target, under);
          if (!fixed) {
            // Its structure is incomplete: heal it once, then look again.
            await ensureCmoStructures(deps, bot.userId);
            pages = await deps.repos.pages.listBySpace(teamId, target);
            fixed = findRolePage(pages, target, under);
          }
          if (!fixed) return failure("Your product Space is still being set up. Try again later.");
          if (parentId !== undefined && holdingRoleOf(target, pages, parentId) !== under)
            return failure(NOT_IN_SECTIONS);
          holder = under;
          parent = parentId ?? fixed.id;
        } else if (parentId !== undefined) {
          holder = holdingRoleOf(target, pages, parentId);
          parent = parentId;
        }
        if (!holder || !parent) return failure(NOT_IN_SECTIONS);
        const page = await addPage(deps, teamId, {
          spaceId: target,
          parentId: parent,
          title,
          body,
          author: "bot",
        });
        await changed(page.spaceId);
        return text(
          `Created ${pageReferenceLink(page)} under ${cmoCanonicalTitle(holder)}.\nTool reference: Created page ${page.id} in space ${page.spaceId}, revision ${page.revision}.`,
        );
      }
      case "page_section_write": {
        const { pageId, heading, lines, revision } = parsed.data as z.infer<
          typeof SPACE_TOOL_SCHEMAS.page_section_write
        >;
        const before = await findScopedPage(deps, run, teamId, pageId);
        if (!before) return failure("Page not found.");
        const refusal = rewriteRefusal(before, name);
        if (refusal) return failure(refusal);
        const body = replaceSection(before.body, heading, lines);
        if (!PageBodyInput.safeParse(body).success) return failure(SECTION_TOO_LONG);
        // The new body comes from the page as read; it is saved only while the page
        // still stands at the revision the bot named, so a write in between wins.
        const page = await editPage(deps, teamId, { pageId, body, author: "bot", revision });
        return savedPage(deps, run, bot.userId, page, before.title);
      }
      case "space_create": {
        const { name: spaceName } = parsed.data as z.infer<typeof SPACE_TOOL_SCHEMAS.space_create>;
        const space = await addSpace(deps, teamId, spaceName);
        await changed(space.id);
        return text(`Created space ${space.id}.`);
      }
    }
  } catch (error) {
    return failure(failureText(error));
  }
}
