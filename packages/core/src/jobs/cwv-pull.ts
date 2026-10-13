import type { SiteAudit } from "../integrations/index.js";
import type { JobDeps, JobPayload } from "../jobs.js";
import { parseAllowedUrl } from "../url-policy.js";
import { findTemplatePage, replaceSection, rewritePage } from "./page-sections.js";

/**
 * Core Web Vitals for the owner's home page, from PageSpeed Insights through
 * the SiteAudit adapter, one line per strategy per run on the Site snapshot
 * page's "## Web vitals" section, newest last and bounded. Only the page's
 * scores and timings are kept; the audit's issue list stays with the run.
 */
export const WEB_VITALS_HEADING = "## Web vitals";
export const WEB_VITALS_LINES_MAX = 10;
export const WEB_VITALS_STRATEGIES = ["mobile", "desktop"] as const;
const SEP = " · ";

type Audit = Awaited<ReturnType<SiteAudit["audit"]>>;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const score = (value: number) => Math.round(value <= 1 ? value * 100 : value);

/** One line: the date, the strategy, the performance score and the vitals the audit measured. */
export function webVitalsLine(date: string, strategy: string, audit: Audit): string {
  const parts = [date, strategy];
  const performance = audit.scores.performance;
  if (performance !== undefined) parts.push(`performance ${score(performance)}`);
  if (audit.lcpMs !== undefined) parts.push(`LCP ${seconds(audit.lcpMs)}`);
  if (audit.cls !== undefined) parts.push(`CLS ${audit.cls.toFixed(2)}`);
  if (audit.inp !== undefined) parts.push(`INP ${Math.round(audit.inp)} ms`);
  return `- ${parts.join(SEP)}`;
}

/** The section's current lines, bullets kept, so new ones go after them. */
function existingLines(body: string): string[] {
  const rows = body.split("\n");
  const start = rows.findIndex((row) => row.trim() === WEB_VITALS_HEADING);
  if (start < 0) return [];
  const lines: string[] = [];
  for (const row of rows.slice(start + 1)) {
    if (/^##\s/.test(row)) break;
    if (row.trim()) lines.push(row.trimEnd());
  }
  return lines;
}

export async function cwvPullJob(deps: JobDeps, payload: JobPayload): Promise<void> {
  const audit = deps.connections?.providers.audit;
  const url = payload.url ? parseAllowedUrl(payload.url) : null;
  if (!audit || !url) return;
  const page = await findTemplatePage(deps, payload.botId, "site");
  if (!page) return;
  const date = deps.now().toISOString().slice(0, 10);
  const lines: string[] = [];
  for (const strategy of WEB_VITALS_STRATEGIES) {
    try {
      lines.push(webVitalsLine(date, strategy, await audit.audit({ url: url.href, strategy })));
    } catch {
      lines.push(`- ${date}${SEP}${strategy}${SEP}no reading`);
    }
  }
  await rewritePage(deps, page, (body) =>
    replaceSection(
      body,
      WEB_VITALS_HEADING,
      [...existingLines(body), ...lines].slice(-WEB_VITALS_LINES_MAX),
    ),
  );
}
