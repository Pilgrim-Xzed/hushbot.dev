import type { Limit } from "@hush/contracts";
import {
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_QUERY_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  PageBodyInput,
  PageTitleInput,
  SPACES_PER_WORKSPACE_MAX,
  SpaceNameInput,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import type { ChatDeps } from "./chat.js";
import type { Page } from "./domain.js";
import { LimitReachedError } from "./errors.js";
import {
  addPage,
  addSpace,
  editPage,
  PageConflictError,
  PageNotFoundError,
  requireWorkspace,
  SpaceNotFoundError,
} from "./spaces.js";

/** page_write and space_create calls one run may make. */
export const SPACE_WRITES_PER_RUN_MAX = 25;
const LIST_OUTPUT_CHARS = 8_000;
const READ_OUTPUT_CHARS = 20_000;
const SNIPPET_CHARS = 160;
/** How much of a snippet comes before the match. */
const SNIPPET_LEAD_CHARS = 60;

const id = z.string().min(1).max(64);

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
    parentId: id.optional().describe("The page a new page goes under; omit it for the top level"),
    title: PageTitleInput.optional().describe("Required for a new page; renames an existing one"),
    body: PageBodyInput.describe("The page's whole markdown text; replaces what is there"),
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
  /** page_write and space_create calls made, capped at SPACE_WRITES_PER_RUN_MAX. */
  writes: number;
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
        "List your workspace spaces and the pages in each as an indented outline, with their ids. Spaces hold the markdown pages your owner and all their bots share.",
      inputSchema: SPACE_TOOL_SCHEMAS.spaces_list,
    },
    {
      name: "pages_search",
      description:
        "Search the titles and text of all workspace pages, ignoring case. Returns matching page ids with a short snippet; read a whole page with page_read.",
      inputSchema: SPACE_TOOL_SCHEMAS.pages_search,
    },
    {
      name: "page_read",
      description: "Read one page: its title, revision, who last edited it, and its markdown text.",
      inputSchema: SPACE_TOOL_SCHEMAS.page_read,
    },
    {
      name: "page_write",
      description: `Write a markdown page. With pageId, replace that page's text (and its title, if given). Without pageId, create a page in spaceId, under parentId if given; it needs a title. Pages nest at most ${PAGE_DEPTH_MAX} deep.`,
      inputSchema: SPACE_TOOL_SCHEMAS.page_write,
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
  if (name === "page_write" || name === "space_create") {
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
    const changed = async (spaceId: string): Promise<void> => {
      // Every bot in this owned workspace sees the shared-library refresh. No page content is evented.
      const bots = await deps.repos.bots.listByUserId(bot.userId).catch(() => []);
      await Promise.all(
        bots.map((entry) =>
          deps.events
            .append(entry.id, (seq) => ({ type: "space.changed", seq, spaceId }))
            .catch(() => {}),
        ),
      );
    };
    switch (name) {
      case "spaces_list": {
        const spaces = await deps.repos.spaces.listByTeamId(teamId);
        if (spaces.length === 0) {
          return text("You have no spaces yet. Create one with space_create.");
        }
        const lines: string[] = [];
        for (const space of spaces) {
          lines.push(`Space "${space.name}" (id ${space.id})`);
          const rows = outline(await deps.repos.pages.listBySpace(teamId, space.id));
          if (rows.length === 0) lines.push("  (no pages)");
          for (const { page, depth } of rows) {
            lines.push(`${"  ".repeat(depth)}- ${page.title} (id ${page.id})`);
          }
        }
        return text(clip(lines.join("\n"), LIST_OUTPUT_CHARS));
      }
      case "pages_search": {
        const { query, limit } = parsed.data as z.infer<typeof SPACE_TOOL_SCHEMAS.pages_search>;
        const pages = await deps.repos.pages.searchByTeamId(teamId, query, limit);
        if (pages.length === 0) return text("No pages match.");
        const spaces = new Map(
          (await deps.repos.spaces.listByTeamId(teamId)).map((space) => [space.id, space.name]),
        );
        return text(
          pages
            .map(
              (page) =>
                `- ${page.title} (id ${page.id}) in "${spaces.get(page.spaceId) ?? ""}"\n  ${snippet(page.body, query)}`,
            )
            .join("\n"),
        );
      }
      case "page_read": {
        const { pageId } = parsed.data as z.infer<typeof SPACE_TOOL_SCHEMAS.page_read>;
        const page = await deps.repos.pages.findById(teamId, pageId);
        if (!page) return failure("Page not found.");
        const editor = page.updatedBy === "bot" ? "a workspace bot" : "your owner";
        return text(
          [
            `Title: ${page.title}`,
            `Page ${page.id} in space ${page.spaceId}, revision ${page.revision}, last edited by ${editor}.`,
            "---",
            page.body.length > 0 ? clip(page.body, READ_OUTPUT_CHARS) : "(empty)",
          ].join("\n"),
        );
      }
      case "page_write": {
        const { pageId, spaceId, parentId, title, body } = parsed.data as z.infer<
          typeof SPACE_TOOL_SCHEMAS.page_write
        >;
        if (pageId) {
          // The bot's writes always apply; the owner's own saves carry the revision check.
          const page = await editPage(deps, teamId, {
            pageId,
            body,
            ...(title === undefined ? {} : { title }),
            author: "bot",
          });
          await changed(page.spaceId);
          return text(`Saved page ${page.id} (revision ${page.revision}).`);
        }
        if (!spaceId) return failure("Give spaceId to create a page, or pageId to rewrite one.");
        if (title === undefined) return failure("A new page needs a title.");
        const page = await addPage(deps, teamId, {
          spaceId,
          parentId: parentId ?? null,
          title,
          body,
          author: "bot",
        });
        await changed(page.spaceId);
        return text(`Created page ${page.id} in space ${page.spaceId}.`);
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
