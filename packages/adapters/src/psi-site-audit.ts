import type { AuditIssue, SiteAudit } from "@hush/core";
import { parseAllowedUrl, UnsafeUrlError } from "@hush/core";
import * as z from "zod";
import { providerJson } from "./publisher-http.js";

/**
 * PageSpeed Insights v5: Lighthouse lab scores and the field INP for one
 * public URL. Needs no connection; an optional API key raises the quota and
 * travels in a header, never the query. Only URLs the url policy allows
 * are sent, so Google is never asked to fetch a private address.
 */
export const PSI_API_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
export const PSI_CATEGORIES = ["performance", "seo", "accessibility", "best-practices"] as const;
export const AUDIT_ISSUES_MAX = 20;
const ISSUE_SCORE_BELOW = 0.9;
const SCORED_MODES: ReadonlySet<string> = new Set(["binary", "numeric", "metricSavings"]);

const AuditSchema = z.object({
  id: z.string().max(100).optional(),
  title: z.string().max(300).optional(),
  score: z.number().nullable().optional(),
  scoreDisplayMode: z.string().max(40).optional(),
  displayValue: z.string().max(300).optional(),
  numericValue: z.number().optional(),
});
const ResultSchema = z.object({
  lighthouseResult: z
    .object({
      categories: z
        .record(z.string(), z.object({ score: z.number().nullable().optional() }))
        .optional(),
      audits: z.record(z.string(), AuditSchema).optional(),
    })
    .optional(),
  loadingExperience: z
    .object({
      metrics: z.record(z.string(), z.object({ percentile: z.number().optional() })).optional(),
    })
    .optional(),
});

export function createPsiSiteAudit(
  options: { fetch?: typeof fetch; apiKey?: string; now?: () => Date } = {},
): SiteAudit {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  return {
    async audit({ url, strategy }) {
      const allowed = parseAllowedUrl(url);
      if (!allowed) throw new UnsafeUrlError();
      const query = new URLSearchParams({ url: allowed.href, strategy });
      for (const category of PSI_CATEGORIES) query.append("category", category);
      const result = await providerJson(
        fetcher,
        {
          method: "GET",
          url: `${PSI_API_URL}?${query}`,
          headers: options.apiKey ? { "x-goog-api-key": options.apiKey } : {},
        },
        ResultSchema,
      );
      const lighthouse = result.lighthouseResult;
      const scores: Record<string, number> = {};
      for (const [category, entry] of Object.entries(lighthouse?.categories ?? {})) {
        if (typeof entry.score === "number") scores[category] = Math.round(entry.score * 100);
      }
      const audits = lighthouse?.audits ?? {};
      const issues: AuditIssue[] = [];
      for (const [id, audit] of Object.entries(audits)) {
        if (!SCORED_MODES.has(audit.scoreDisplayMode ?? "")) continue;
        if (typeof audit.score !== "number" || audit.score >= ISSUE_SCORE_BELOW) continue;
        issues.push({
          id: audit.id ?? id,
          title: audit.title ?? id,
          score: audit.score,
          ...(audit.displayValue === undefined ? {} : { displayValue: audit.displayValue }),
        });
      }
      issues.sort((a, b) => (a.score ?? 1) - (b.score ?? 1) || a.id.localeCompare(b.id));
      const lcp = audits["largest-contentful-paint"]?.numericValue;
      const cls = audits["cumulative-layout-shift"]?.numericValue;
      const inp = result.loadingExperience?.metrics?.INTERACTION_TO_NEXT_PAINT?.percentile;
      return {
        ...(lcp === undefined ? {} : { lcpMs: Math.round(lcp) }),
        ...(cls === undefined ? {} : { cls }),
        ...(inp === undefined ? {} : { inp }),
        scores,
        issues: issues.slice(0, AUDIT_ISSUES_MAX),
        at: now(),
      };
    },
  };
}
