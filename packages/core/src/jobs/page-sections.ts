import type { CmoRole } from "@hush/contracts";
import { findCmoPage } from "../cmo-space.js";
import type { Page } from "../domain.js";
import type { JobDeps } from "../jobs.js";

/**
 * How jobs write into the CMO Space's pages: one H2 section at a time,
 * leaving the rest of the page as the bot and owner left it. Jobs write as
 * the bot; a concurrent edit wins once and the write is retried from the
 * re-read page.
 */

/**
 * The bot's fixed page for `role` (found by its id, wherever it sits), or
 * null when the bot has no ready template Space or the page is gone.
 */
export async function findTemplatePage(
  deps: Pick<JobDeps, "repos">,
  botId: string,
  role: CmoRole,
): Promise<Page | null> {
  return findCmoPage(deps, botId, role);
}

/**
 * The page with the section under `heading` replaced by `lines` (an empty
 * list leaves the heading alone on its own), or with the section added at
 * the end when the page has none. Other sections keep their text exactly.
 */
export function replaceSection(body: string, heading: string, lines: readonly string[]): string {
  const rows = body.split("\n");
  const start = rows.findIndex((row) => row.trim() === heading);
  const section = lines.length > 0 ? [heading, "", ...lines, ""] : [heading, ""];
  if (start < 0) {
    const base = body.trimEnd();
    return `${base ? `${base}\n\n` : ""}${section.join("\n").trimEnd()}\n`;
  }
  const next = rows.findIndex((row, index) => index > start && /^##\s/.test(row));
  const rebuilt = [...rows.slice(0, start), ...section];
  if (next >= 0) rebuilt.push(...rows.slice(next));
  return `${rebuilt.join("\n").replace(/\n+$/, "")}\n`;
}

/**
 * Rewrites the page's body through `transform` as the bot, retrying once
 * from the current page when someone wrote in between; a second loss leaves
 * the page to the next run. The page is read afresh first: a copy held
 * through a job's work would put back a move made meanwhile (moves keep the
 * revision). True when the write landed.
 */
export async function rewritePage(
  deps: Pick<JobDeps, "repos" | "now">,
  page: Page,
  transform: (body: string) => string,
): Promise<boolean> {
  let current: Page | null = await deps.repos.pages.findById(page.teamId, page.id);
  for (let attempt = 0; current && attempt < 2; attempt += 1) {
    const body = transform(current.body);
    if (body === current.body) return true;
    const next: Page = {
      ...current,
      body,
      revision: current.revision + 1,
      updatedBy: "bot",
      updatedAt: deps.now(),
    };
    if (await deps.repos.pages.update(next, current.revision)) return true;
    current = await deps.repos.pages.findById(page.teamId, page.id);
  }
  return false;
}
