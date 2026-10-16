import type { WorkflowBlock, WorkflowPhase, WorkflowStatus, WorkflowStep } from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  findBotTemplate,
  toolLabel,
  WORKFLOW_ID_MAX_LENGTH,
  WORKFLOW_LABEL_MAX_LENGTH,
  WORKFLOW_PHASE_TITLE_MAX_LENGTH,
  WORKFLOW_PHASES_MAX,
  WORKFLOW_SITEMAP_STEP,
  WORKFLOW_STEP_COUNT_MAX,
  WORKFLOW_STEPS_MAX,
  WorkflowPhaseSchema,
  WorkflowStepSchema,
} from "@hush/contracts";
import { pageText, summarizeHtml } from "./html.js";
import {
  CRAWL_CONCURRENCY,
  fetchOk,
  pageUrl,
  SITE_SNAPSHOT_PAGE_BYTES,
  safeTitle,
  sitemapPages,
  tryFetch,
} from "./jobs/site-crawl.js";
import { clipText } from "./question-tool.js";
import type { SafeFetch } from "./safe-fetch.js";
import { mediaType } from "./safe-fetch.js";

/**
 * The research run: the owner hands their CMO bot a website as a site
 * message, the transcript keeps the address, and the server builds the
 * instruction from it here. This is the only place that text lives. Before
 * the model's turn the server reads the site itself (the Site phase of the
 * reply's workflow block); the page texts live in memory for that one
 * prompt and never in a block, a page, a log or an event.
 */
export function productResearchPrompt(url: string, autopilotSetup = false): string {
  if (autopilotSetup)
    return `Research my product website: ${url}\n\nRead the public pages, save and use our product brief with sources, then save a focused marketing plan and start recurring preparation. Keep assumptions explicit and continue without brief or plan review. If you cannot access the site, ask me for its content.`;
  return `Research my product website: ${url}\n\nRead the public pages, prepare our product brief with sources, and bring it to me for review. Recommend the most useful next marketing action. If you cannot access the site, ask me for its content.`;
}

/** Pages the Site phase reads: the one the owner gave, then up to seven more. */
export const RESEARCH_PAGES_MAX = 8;
/** The Site phase's whole budget; a page still in flight when it runs out is left to its own timeout. */
export const RESEARCH_SITE_PHASE_MS = 20_000;
/** Paths worth reading first, in this order, one page each. */
export const RESEARCH_PAGE_KEYWORDS = [
  "pricing",
  "about",
  "product",
  "features",
  "docs",
  "faq",
  "blog",
  "changelog",
  "customers",
  "security",
] as const;
export const RESEARCH_PAGES_HEADING = "## Site pages";
export const RESEARCH_READ_NOTE = "I already read the site for you; the pages are below.";
export const RESEARCH_UNREAD_NOTE = "The site could not be read; ask your owner for its content.";

/**
 * The Product brief's H2s, in order, as the CMO template's page lays them
 * out: the one copy the research prompt names when it asks for a brief.
 */
export const BRIEF_HEADINGS: readonly string[] = (
  findBotTemplate("cmo")?.pages.find((page) => page.title === CMO_PAGE_TITLES.brief)?.body ?? ""
)
  .split(/\r?\n/)
  .filter((line) => /^##\s/.test(line))
  .map((line) => line.trim());

/** The Product brief a research run writes or updates: its page as this run found it. */
export interface ResearchBrief {
  id: string;
  revision: number;
  /**
   * The Space is new (the brief, Campaign and Results read as the template
   * wrote them): the run writes the brief instead of reading it.
   */
  unset: boolean;
  /** The date the brief's sources are checked on, YYYY-MM-DD. */
  today: string;
}

/** One page as the model's prompt carries it. */
export interface ResearchPage {
  /** The URL's pathname only, never its query. */
  path: string;
  /** The page's title as `safeTitle` records it. */
  title: string;
  text: string;
}

/**
 * What the run does with the Product brief. A new Space holds only
 * templates, so the model writes the brief in one call and presents it,
 * reading nothing in the Space first; with pages read, in two steps, opening
 * the site itself only when they miss something essential. With none read,
 * the facts come first (its own computer, or the owner), never invented. A
 * brief already set is read once and updated.
 */
function briefSteps(brief: ResearchBrief, read: boolean, autopilotSetup = false): string {
  if (!brief.unset) {
    return `Read the Product brief once (page ${brief.id}), update what the site changed while keeping the owner's edits, then present it.`;
  }
  const write = `write the Product brief with one page_write to page ${brief.id} at revision ${brief.revision}, keeping its headings (${BRIEF_HEADINGS.join(", ")}) and citing each claim with its page path and today's date (${brief.today}); then present it with present_marketing, naming the most useful next marketing action in the intro.`;
  return [
    `The Space is new: Product brief (page ${brief.id}, revision ${brief.revision}), Campaign and Results are still templates, so there is nothing to read there.`,
    read ? `Do this in two steps: ${write}` : `Once you have the site's facts, ${write}`,
    read
      ? autopilotSetup
        ? "For the brief, use the site evidence below without repeating the crawl or reading a playbook. Then read the Campaign page and save the initial plan."
        : "Don't search or read the Space, don't read a playbook, and don't open the site in your browser or shell unless something essential is missing below; if it is, say what and ask after the review."
      : "Don't search or read the Space, and don't read a playbook.",
  ].join(" ");
}

/**
 * The research run's prompt: the instruction; when the server read pages,
 * a line saying so; what to do with the Product brief, when the run found
 * its page; then the pages read, as sections. `null` pages mean the server
 * never tried (no fetch is configured): the bot reads the site with its own
 * computer. An empty list means it tried and read nothing.
 */
export function researchPrompt(
  url: string,
  pages: readonly ResearchPage[] | null,
  brief?: ResearchBrief,
  autopilotSetup = false,
): string {
  const read = pages !== null && pages.length > 0;
  const parts = [productResearchPrompt(url, autopilotSetup)];
  if (read) parts.push(RESEARCH_READ_NOTE);
  if (brief) parts.push(briefSteps(brief, read, autopilotSetup));
  if (autopilotSetup)
    parts.push(
      "Autopilot setup: use these site facts to save and present the brief, then continue directly to saving and presenting the initial campaign plan. The brief and plan are saved receipts, not requests for review. Start the delegated recurring preparation without waiting for an owner reply.",
    );
  if (read) {
    const sections = pages.map((page) => `### ${page.path} — ${page.title}\n${page.text}`);
    parts.push(`${RESEARCH_PAGES_HEADING}\n\n${sections.join("\n\n")}`);
  } else if (pages !== null) {
    parts.push(RESEARCH_UNREAD_NOTE);
  }
  return parts.join("\n\n");
}

/** A page URL as the research reads it: same origin, no query, no fragment. */
function researchUrl(origin: string, candidate: string): string | null {
  const page = pageUrl(origin, candidate);
  if (!page) return null;
  const url = new URL(page);
  url.search = "";
  return url.href;
}

/**
 * Which of the site's pages to read after `root`: for each keyword in
 * order, the first candidate whose path names it, then the first remaining
 * candidates, up to `max`. Candidates off the root's origin, repeated, or
 * not pages (images, scripts, feeds) are skipped; the root itself is never
 * repeated.
 */
export function pickResearchPages(
  root: string,
  candidates: readonly string[],
  max: number = RESEARCH_PAGES_MAX - 1,
): string[] {
  let origin: string;
  const seen = new Set<string>();
  try {
    const url = new URL(root);
    url.search = "";
    url.hash = "";
    origin = url.origin;
    seen.add(url.href);
  } catch {
    return [];
  }
  const urls: string[] = [];
  for (const candidate of candidates) {
    const url = researchUrl(origin, candidate);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  const picked: string[] = [];
  const taken = new Set<string>();
  const take = (url: string): void => {
    taken.add(url);
    picked.push(url);
  };
  for (const keyword of RESEARCH_PAGE_KEYWORDS) {
    if (picked.length >= max) break;
    const match = urls.find(
      (url) => !taken.has(url) && new URL(url).pathname.toLowerCase().includes(keyword),
    );
    if (match) take(match);
  }
  for (const url of urls) {
    if (picked.length >= max) break;
    if (!taken.has(url)) take(url);
  }
  return picked;
}

/**
 * What the crawl reports as it goes: a step began, or ended with its
 * outcome. `label` is the page's path (or "Sitemap"); `detail` the page's
 * title, or what the sitemap listed. Never page text, never a reason.
 */
export type ResearchStepEvent =
  | { type: "step.started"; id: string; label: string }
  | { type: "step.finished"; id: string; ok: boolean; detail?: string };
export type ResearchReport = (event: ResearchStepEvent) => void | Promise<void>;

export interface CrawlForBriefOptions {
  /** Pages to read in all, the first one included; RESEARCH_PAGES_MAX by default. */
  pagesMax?: number;
  /** The whole phase's budget in wall-clock milliseconds; RESEARCH_SITE_PHASE_MS by default. */
  phaseMs?: number;
}

function pathOf(href: string): string {
  try {
    return new URL(href).pathname || "/";
  } catch {
    return "/";
  }
}

function isHtml(contentType: string): boolean {
  const type = mediaType(contentType);
  return type === "" || type === "text/html" || type === "application/xhtml+xml";
}

/**
 * The Site phase: the sitemap, the page the owner gave, then the pages
 * `pickResearchPages` chooses from the sitemap and that page's links, a few
 * at a time, each read over the SSRF-guarded fetch and reduced to text.
 * Every step is reported as it starts and ends; a fetch that fails is a
 * step error, never a throw. Stops scheduling at the abort signal or the
 * phase budget: a page still in flight then is reported as an error at
 * once and left to its own timeout. Resolves to the pages read, in step
 * order. Only a report that throws (storage) propagates.
 */
export async function crawlForBrief(
  fetch: SafeFetch,
  url: string,
  report: ResearchReport,
  signal: AbortSignal,
  options: CrawlForBriefOptions = {},
): Promise<ResearchPage[]> {
  const others = Math.max(0, (options.pagesMax ?? RESEARCH_PAGES_MAX) - 1);
  let start: URL;
  try {
    start = new URL(url);
  } catch {
    return [];
  }
  start.hash = "";
  const slots: (ResearchPage | undefined)[] = [];
  const open = new Set<string>();
  let closed = signal.aborted;

  const startStep = async (id: string, label: string): Promise<boolean> => {
    if (closed) return false;
    open.add(id);
    await report({ type: "step.started", id, label });
    return true;
  };
  // Once per step: a late result after the phase closed is ignored.
  const finishStep = async (id: string, ok: boolean, detail?: string): Promise<void> => {
    if (!open.delete(id)) return;
    await report({ type: "step.finished", id, ok, ...(detail === undefined ? {} : { detail }) });
  };
  const readPage = async (
    href: string,
    slot: number,
  ): Promise<{ finalUrl: string; links: string[] } | null> => {
    const id = `page-${slot + 1}`;
    const path = pathOf(href);
    if (!(await startStep(id, path))) return null;
    const result = await tryFetch(fetch, href, SITE_SNAPSHOT_PAGE_BYTES);
    if (closed) return null;
    if (!result || !fetchOk(result) || !isHtml(result.contentType)) {
      await finishStep(id, false);
      return null;
    }
    const summary = summarizeHtml(result.text, result.finalUrl);
    const title = safeTitle(summary.title);
    slots[slot] = { path, title, text: pageText(result.text) };
    await finishStep(id, true, title);
    return { finalUrl: result.finalUrl, links: summary.links };
  };
  const work = async (): Promise<void> => {
    let listed: string[] = [];
    if (await startStep(WORKFLOW_SITEMAP_STEP.id, WORKFLOW_SITEMAP_STEP.label)) {
      listed = await sitemapPages(fetch, start.origin);
      const count = listed.length;
      await finishStep(
        WORKFLOW_SITEMAP_STEP.id,
        true,
        count === 0 ? "none found" : `${count} ${count === 1 ? "page" : "pages"} listed`,
      );
    }
    const home = await readPage(start.href, 0);
    const picked = pickResearchPages(
      home?.finalUrl ?? start.href,
      [...listed, ...(home?.links ?? [])],
      others,
    );
    let next = 0;
    const lane = async (): Promise<void> => {
      while (!closed && next < picked.length) {
        const index = next;
        next += 1;
        await readPage(picked[index] as string, index + 1);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CRAWL_CONCURRENCY, picked.length) }, lane));
  };
  const close = async (): Promise<void> => {
    closed = true;
    for (const id of [...open]) await finishStep(id, false);
  };

  let stop = (): void => {};
  const stopped = new Promise<"stopped">((resolve) => {
    stop = () => resolve("stopped");
  });
  const timer = setTimeout(stop, options.phaseMs ?? RESEARCH_SITE_PHASE_MS);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const working = work();
  try {
    const outcome = await Promise.race([working.then(() => "done" as const), stopped]);
    if (outcome === "stopped") {
      // Abandoned: whatever it still reports is ignored, and nothing is unhandled.
      working.catch(() => {});
      await close();
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
  return slots.flatMap((page) => (page ? [page] : []));
}

/** What the Brief phase calls each of the model's tools, by name. */
const BRIEF_STEP_LABELS: Readonly<Record<string, string>> = {
  page_read: "Reading the Space",
  pages_search: "Searching the Space",
  spaces_list: "Listing spaces",
  items_list: "Checking the ledger",
  skill_read: "Reading a playbook",
  page_write: "Writing the brief",
  present_marketing: "Preparing the review",
  computer_observe: "Opening the site",
  computer_act: "Opening the site",
  shell: "Opening the site",
  ask: "Asking you",
};

/** A tool call as a Brief-phase step names it; the tool's label for the rest. */
export function briefStepLabel(name: string): string {
  return BRIEF_STEP_LABELS[name] ?? toolLabel(name);
}

const duration = (ms: number): number => (Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0);

/** One of the model's tool calls inside a Brief-phase step. */
interface BriefCall {
  status: "running" | "done" | "error";
  durationMs?: number;
  /** When it began and, once settled, ended, on the mirror's own count of calls and settlements. */
  began: number;
  ended?: number;
}

/** The Brief phase's mirror of the model's tool calls, keyed by each call's tool block id. */
export interface BriefMirror {
  /** A call began: it joins the last step when the labels match, or starts one. */
  call(id: string, name: string): void;
  /** A call ended; one never seen begins first (a runtime that reports only completions). */
  settle(id: string, name: string, ok: boolean, durationMs?: number): void;
}

/**
 * Mirrors the model's tool calls into `phase` as steps. A call whose label
 * equals the phase's last step's folds into that step (A, A, B, A becomes
 * A ×2, B, A): its count grows (absent for one call), it is running while
 * any of its calls runs, then an error if a call failed and no call begun
 * after that failure succeeded, else done (a retry that worked is done; a
 * failure beside calls already under way is not), and its duration is its
 * finished calls' summed. Any other call starts a step, up to
 * WORKFLOW_STEPS_MAX rows; a call that would start one more is not shown.
 */
export function createBriefMirror(phase: WorkflowPhase): BriefMirror {
  const calls = new Map<string, { step: WorkflowStep; call: BriefCall }>();
  const held = new Map<WorkflowStep, BriefCall[]>();
  // Ids count the steps ever made: one `sanitizeWorkflow` dropped never comes back as a twin.
  let made = phase.steps.length;
  let clock = 0;
  const fold = (step: WorkflowStep): void => {
    const all = held.get(step) ?? [];
    if (all.length > 1) step.count = Math.min(all.length, WORKFLOW_STEP_COUNT_MAX);
    const retried = (failed: BriefCall) =>
      all.some(
        (later) =>
          later.status === "done" && failed.ended !== undefined && later.began > failed.ended,
      );
    step.status = all.some((call) => call.status === "running")
      ? "running"
      : all.some((call) => call.status === "error" && !retried(call))
        ? "error"
        : "done";
    const timed = all.flatMap((call) => (call.durationMs === undefined ? [] : [call.durationMs]));
    if (timed.length > 0) step.durationMs = timed.reduce((sum, ms) => sum + duration(ms), 0);
  };
  const call = (id: string, name: string): void => {
    if (calls.has(id)) return;
    const label = briefStepLabel(name);
    const last = phase.steps.at(-1);
    let step: WorkflowStep;
    if (last && held.has(last) && last.label === label) {
      step = last;
    } else {
      if (phase.steps.length >= WORKFLOW_STEPS_MAX) return;
      made += 1;
      step = { id: `tool-${made}`, label, status: "running" };
      phase.steps.push(step);
      held.set(step, []);
    }
    clock += 1;
    const entry: BriefCall = { status: "running", began: clock };
    calls.set(id, { step, call: entry });
    held.get(step)?.push(entry);
    fold(step);
  };
  const settle = (id: string, name: string, ok: boolean, durationMs?: number): void => {
    call(id, name);
    const known = calls.get(id);
    if (known?.call.status !== "running") return;
    known.call.status = ok ? "done" : "error";
    clock += 1;
    known.call.ended = clock;
    if (durationMs !== undefined) known.call.durationMs = durationMs;
    fold(known.step);
  };
  return { call, settle };
}

/**
 * Fits a workflow block to its schema in place before it is persisted or
 * published: titles, labels and details clipped, ids cut, counts capped,
 * and any step or phase that would still fail dropped. The block itself
 * then always parses.
 */
export function sanitizeWorkflow(block: WorkflowBlock): void {
  block.title = clipText(block.title, WORKFLOW_LABEL_MAX_LENGTH) || "Site";
  if (block.durationMs !== undefined) block.durationMs = duration(block.durationMs);
  block.phases = block.phases
    .flatMap((phase) => {
      phase.id = phase.id.slice(0, WORKFLOW_ID_MAX_LENGTH);
      phase.title = clipText(phase.title, WORKFLOW_PHASE_TITLE_MAX_LENGTH);
      if (phase.durationMs !== undefined) phase.durationMs = duration(phase.durationMs);
      phase.steps = phase.steps
        .flatMap((step) => {
          step.id = step.id.slice(0, WORKFLOW_ID_MAX_LENGTH);
          step.label = clipText(step.label, WORKFLOW_LABEL_MAX_LENGTH);
          if (step.detail !== undefined) {
            const detail = clipText(step.detail, WORKFLOW_LABEL_MAX_LENGTH);
            if (detail) step.detail = detail;
            else delete step.detail;
          }
          if (step.durationMs !== undefined) step.durationMs = duration(step.durationMs);
          return WorkflowStepSchema.safeParse(step).success ? [step] : [];
        })
        .slice(0, WORKFLOW_STEPS_MAX);
      return WorkflowPhaseSchema.safeParse(phase).success ? [phase] : [];
    })
    .slice(0, WORKFLOW_PHASES_MAX);
}

/**
 * Settles a workflow in place as its run ends: running steps become errors,
 * running phases done (for a run that completed) or failed, and the block
 * takes `status`. `elapsed(id)` gives how long the step, phase or block of
 * that id ran; absent, no duration is written.
 */
export function settleWorkflow(
  block: WorkflowBlock,
  status: Exclude<WorkflowStatus, "running">,
  elapsed: (id: string) => number | undefined = () => undefined,
): void {
  const stamp = (item: { id: string; durationMs?: number }): void => {
    const ms = elapsed(item.id);
    if (ms !== undefined) item.durationMs = duration(ms);
  };
  for (const phase of block.phases) {
    for (const step of phase.steps) {
      if (step.status !== "running") continue;
      step.status = "error";
      stamp(step);
    }
    if (phase.status !== "running") continue;
    phase.status = status === "done" ? "done" : "failed";
    stamp(phase);
  }
  block.status = status;
  stamp(block);
}
