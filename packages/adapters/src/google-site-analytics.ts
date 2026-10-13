import type {
  AnalyticsRow,
  AnalyticsSite,
  DateRange,
  SecretRef,
  SecretVault,
  SiteAnalytics,
} from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import { providerJson } from "./publisher-http.js";

/**
 * Search Console and GA4 with the connection's Google token
 * (webmasters.readonly, analytics.readonly). Sites are the owner's verified
 * Search Console properties ("search") and GA4 properties ("traffic").
 * Every call asks for aggregates by page, query or campaign over a date
 * range; no event-level or user-level data is requested.
 */
export const GSC_API_ORIGIN = "https://www.googleapis.com/webmasters/v3";
export const GSC_INSPECTION_URL =
  "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
export const GA4_DATA_API_ORIGIN = "https://analyticsdata.googleapis.com/v1beta";
export const GA4_ADMIN_API_ORIGIN = "https://analyticsadmin.googleapis.com/v1beta";
export const ANALYTICS_ROWS_MAX = 1000;
const PROPERTY = /^properties\/\d{1,20}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const SitesSchema = z.object({
  siteEntry: z
    .array(
      z.object({ siteUrl: z.string().min(1).max(500), permissionLevel: z.string().optional() }),
    )
    .optional(),
});
const SummariesSchema = z.object({
  accountSummaries: z
    .array(
      z.object({
        propertySummaries: z
          .array(
            z.object({
              property: z.string().regex(PROPERTY),
              displayName: z.string().max(200).optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});
const SearchRowsSchema = z.object({
  rows: z
    .array(
      z.object({
        keys: z.array(z.string().max(2000)).min(1),
        clicks: z.number().optional(),
        impressions: z.number().optional(),
        ctr: z.number().optional(),
        position: z.number().optional(),
      }),
    )
    .optional(),
});
const ReportSchema = z.object({
  rows: z
    .array(
      z.object({
        dimensionValues: z.array(z.object({ value: z.string().max(2000).optional() })),
        metricValues: z.array(z.object({ value: z.string().max(40).optional() })),
      }),
    )
    .optional(),
});
const InspectionSchema = z.object({
  inspectionResult: z
    .object({
      indexStatusResult: z
        .object({ verdict: z.string().optional(), lastCrawlTime: z.string().optional() })
        .optional(),
    })
    .optional(),
});

function isTrafficSite(site: string): boolean {
  return PROPERTY.test(site);
}

function requireRange(range: DateRange): DateRange {
  if (!DATE.test(range.start) || !DATE.test(range.end) || range.start > range.end) {
    throw new DeliveryError("provider");
  }
  return range;
}

export function createGoogleSiteAnalytics(options: {
  vault: SecretVault;
  fetch?: typeof fetch;
}): SiteAnalytics {
  const fetcher = options.fetch ?? fetch;
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return { Authorization: `Bearer ${blob.accessToken}` };
  }
  async function searchQuery(
    auth: Record<string, string>,
    site: string,
    body: Record<string, unknown>,
  ): Promise<AnalyticsRow[]> {
    if (isTrafficSite(site) || site.length > 500) throw new DeliveryError("provider");
    const result = await providerJson(
      fetcher,
      {
        method: "POST",
        url: `${GSC_API_ORIGIN}/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
        headers: auth,
        body,
      },
      SearchRowsSchema,
    );
    return (result.rows ?? []).map((row) => ({
      key: row.keys[0] ?? "",
      ...(row.clicks === undefined ? {} : { clicks: row.clicks }),
      ...(row.impressions === undefined ? {} : { impressions: row.impressions }),
      ...(row.ctr === undefined ? {} : { ctr: row.ctr }),
      ...(row.position === undefined ? {} : { position: row.position }),
    }));
  }
  return {
    provider: "google",
    async sites(connection) {
      const auth = await headers(connection);
      const search = await providerJson(
        fetcher,
        { method: "GET", url: `${GSC_API_ORIGIN}/sites`, headers: auth },
        SitesSchema,
      );
      const traffic = await providerJson(
        fetcher,
        { method: "GET", url: `${GA4_ADMIN_API_ORIGIN}/accountSummaries`, headers: auth },
        SummariesSchema,
      );
      const sites: AnalyticsSite[] = [];
      for (const entry of search.siteEntry ?? []) {
        if (entry.permissionLevel === "siteUnverifiedUser") continue;
        sites.push({ id: entry.siteUrl, name: entry.siteUrl, kind: "search" });
      }
      for (const account of traffic.accountSummaries ?? []) {
        for (const property of account.propertySummaries ?? []) {
          sites.push({
            id: property.property,
            name: property.displayName || property.property,
            kind: "traffic",
          });
        }
      }
      return sites;
    },
    async pages({ connection, site, range, filter }) {
      const auth = await headers(connection);
      const { start, end } = requireRange(range);
      if (isTrafficSite(site)) {
        const campaign = filter?.utmCampaign;
        const dimension = campaign ? "sessionCampaignName" : "pagePath";
        const match = campaign ?? filter?.page;
        const result = await providerJson(
          fetcher,
          {
            method: "POST",
            url: `${GA4_DATA_API_ORIGIN}/${site}:runReport`,
            headers: auth,
            body: {
              dateRanges: [{ startDate: start, endDate: end }],
              dimensions: [{ name: dimension }],
              metrics: [{ name: "sessions" }],
              limit: String(ANALYTICS_ROWS_MAX),
              ...(match === undefined
                ? {}
                : {
                    dimensionFilter: {
                      filter: {
                        fieldName: dimension,
                        stringFilter: { matchType: "EXACT", value: match },
                      },
                    },
                  }),
            },
          },
          ReportSchema,
        );
        return (result.rows ?? []).map((row) => ({
          key: row.dimensionValues[0]?.value ?? "",
          sessions: Number(row.metricValues[0]?.value ?? 0) || 0,
        }));
      }
      const filters: { dimension: string; operator: string; expression: string }[] = [];
      if (filter?.page)
        filters.push({ dimension: "page", operator: "equals", expression: filter.page });
      if (filter?.utmCampaign) {
        filters.push({
          dimension: "page",
          operator: "contains",
          expression: `utm_campaign=${filter.utmCampaign}`,
        });
      }
      return searchQuery(auth, site, {
        startDate: start,
        endDate: end,
        dimensions: ["page"],
        rowLimit: ANALYTICS_ROWS_MAX,
        ...(filters.length === 0 ? {} : { dimensionFilterGroups: [{ filters }] }),
      });
    },
    async queries({ connection, site, range, limit }) {
      const auth = await headers(connection);
      const { start, end } = requireRange(range);
      return searchQuery(auth, site, {
        startDate: start,
        endDate: end,
        dimensions: ["query"],
        rowLimit: Math.min(Math.max(1, Math.floor(limit)), ANALYTICS_ROWS_MAX),
      });
    },
    async inspect({ connection, site, url }) {
      if (isTrafficSite(site)) throw new DeliveryError("provider");
      const result = await providerJson(
        fetcher,
        {
          method: "POST",
          url: GSC_INSPECTION_URL,
          headers: await headers(connection),
          body: { inspectionUrl: url, siteUrl: site },
        },
        InspectionSchema,
      );
      const status = result.inspectionResult?.indexStatusResult;
      const crawled = status?.lastCrawlTime ? Date.parse(status.lastCrawlTime) : Number.NaN;
      return {
        indexed: status?.verdict === "PASS",
        ...(Number.isNaN(crawled) ? {} : { lastCrawl: new Date(crawled) }),
      };
    },
    async label(connection) {
      const search = await providerJson(
        fetcher,
        { method: "GET", url: `${GSC_API_ORIGIN}/sites`, headers: await headers(connection) },
        SitesSchema,
      );
      return search.siteEntry?.[0]?.siteUrl ?? null;
    },
  };
}
