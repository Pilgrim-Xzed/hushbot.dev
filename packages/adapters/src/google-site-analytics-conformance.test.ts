import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import { createGoogleSiteAnalytics } from "./google-site-analytics.js";
import type { StubFetch } from "./publisher-conformance.js";
import {
  createStubFetch,
  expectFailure,
  siteAnalyticsConformance,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";

const SECRET = "ya29.google-access-token";
const SEARCH_SITE = "sc-domain:example.com";
const PROPERTY = "properties/123";

async function make() {
  const vault = createMemoryVault();
  const connection = await storeConnection(vault, { accessToken: SECRET, refreshToken: "1//r" });
  const stub: StubFetch = createStubFetch((call) => {
    const { origin, pathname } = call.url;
    if (origin === "https://www.googleapis.com") {
      if (call.method === "GET" && pathname === "/webmasters/v3/sites") {
        return {
          json: {
            siteEntry: [
              { siteUrl: SEARCH_SITE, permissionLevel: "siteOwner" },
              { siteUrl: "https://other.example.com/", permissionLevel: "siteUnverifiedUser" },
            ],
          },
        };
      }
      const query = /^\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(pathname);
      if (call.method === "POST" && query) {
        if (decodeURIComponent(query[1] ?? "") !== SEARCH_SITE) return { status: 403, json: {} };
        const body = call.json as { dimensions: string[]; rowLimit: number };
        const keys =
          body.dimensions[0] === "query"
            ? ["hush bots", "quiet software", "private ai"]
            : ["https://example.com/", "https://example.com/blog/hello"];
        return {
          json: {
            rows: keys.slice(0, body.rowLimit).map((key, index) => ({
              keys: [key],
              clicks: 10 - index,
              impressions: 100 - index * 10,
              ctr: 0.1,
              position: 3.5 + index,
            })),
          },
        };
      }
    }
    if (
      origin === "https://analyticsadmin.googleapis.com" &&
      pathname === "/v1beta/accountSummaries"
    ) {
      return {
        json: {
          accountSummaries: [
            { propertySummaries: [{ property: PROPERTY, displayName: "Example web" }] },
          ],
        },
      };
    }
    if (
      origin === "https://analyticsdata.googleapis.com" &&
      call.method === "POST" &&
      pathname === `/v1beta/${PROPERTY}:runReport`
    ) {
      const body = call.json as { dimensions: { name: string }[] };
      const campaign = body.dimensions[0]?.name === "sessionCampaignName";
      return {
        json: {
          rows: [
            {
              dimensionValues: [{ value: campaign ? "item-1" : "/blog/hello" }],
              metricValues: [{ value: "42" }],
            },
          ],
        },
      };
    }
    if (
      origin === "https://searchconsole.googleapis.com" &&
      call.method === "POST" &&
      pathname === "/v1/urlInspection/index:inspect"
    ) {
      return {
        json: {
          inspectionResult: {
            indexStatusResult: { verdict: "PASS", lastCrawlTime: "2026-01-01T12:00:00Z" },
          },
        },
      };
    }
    return undefined;
  });
  const publisher = createGoogleSiteAnalytics({ vault, fetch: stub.fetch });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    writes: () => 0,
    simulate: stubSimulation(stub, new Set()),
  };
}

siteAnalyticsConformance("google", make);

describe("google-site-analytics", () => {
  const range = { start: "2026-01-01", end: "2026-01-07" };
  it("lists verified Search Console sites and GA4 properties", async () => {
    const target = await make();
    expect(await target.publisher.sites(target.connection)).toEqual([
      { id: SEARCH_SITE, name: SEARCH_SITE, kind: "search" },
      { id: PROPERTY, name: "Example web", kind: "traffic" },
    ]);
    expect(await target.publisher.label(target.connection)).toBe(SEARCH_SITE);
  });
  it("asks Search Console for query and page aggregates with the filters", async () => {
    const target = await make();
    const queries = await target.publisher.queries({
      connection: target.connection,
      site: SEARCH_SITE,
      range,
      limit: 2,
    });
    expect(queries).toEqual([
      { key: "hush bots", clicks: 10, impressions: 100, ctr: 0.1, position: 3.5 },
      { key: "quiet software", clicks: 9, impressions: 90, ctr: 0.1, position: 4.5 },
    ]);
    const query = target.stub.calls.at(-1);
    expect(query?.url.pathname).toBe(
      `/webmasters/v3/sites/${encodeURIComponent(SEARCH_SITE)}/searchAnalytics/query`,
    );
    expect(query?.json).toEqual({
      startDate: "2026-01-01",
      endDate: "2026-01-07",
      dimensions: ["query"],
      rowLimit: 2,
    });
    expect(query?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    await target.publisher.pages({
      connection: target.connection,
      site: SEARCH_SITE,
      range,
      filter: { page: "https://example.com/", utmCampaign: "item-1" },
    });
    expect(target.stub.calls.at(-1)?.json).toMatchObject({
      dimensions: ["page"],
      dimensionFilterGroups: [
        {
          filters: [
            { dimension: "page", operator: "equals", expression: "https://example.com/" },
            { dimension: "page", operator: "contains", expression: "utm_campaign=item-1" },
          ],
        },
      ],
    });
  });
  it("asks GA4 for sessions by page, or by campaign with an exact filter", async () => {
    const target = await make();
    const pages = await target.publisher.pages({
      connection: target.connection,
      site: PROPERTY,
      range,
    });
    expect(pages).toEqual([{ key: "/blog/hello", sessions: 42 }]);
    expect(target.stub.calls.at(-1)?.json).toEqual({
      dateRanges: [{ startDate: "2026-01-01", endDate: "2026-01-07" }],
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "sessions" }],
      limit: "1000",
    });
    const campaign = await target.publisher.pages({
      connection: target.connection,
      site: PROPERTY,
      range,
      filter: { utmCampaign: "item-1" },
    });
    expect(campaign).toEqual([{ key: "item-1", sessions: 42 }]);
    expect(target.stub.calls.at(-1)?.json).toMatchObject({
      dimensions: [{ name: "sessionCampaignName" }],
      dimensionFilter: {
        filter: {
          fieldName: "sessionCampaignName",
          stringFilter: { matchType: "EXACT", value: "item-1" },
        },
      },
    });
  });
  it("inspects indexing and refuses a bad range", async () => {
    const target = await make();
    expect(
      await target.publisher.inspect?.({
        connection: target.connection,
        site: SEARCH_SITE,
        url: "https://example.com/blog/hello",
      }),
    ).toEqual({ indexed: true, lastCrawl: new Date("2026-01-01T12:00:00Z") });
    expect(target.stub.calls.at(-1)?.json).toEqual({
      inspectionUrl: "https://example.com/blog/hello",
      siteUrl: SEARCH_SITE,
    });
    await expectFailure(
      target.publisher.queries({
        connection: target.connection,
        site: SEARCH_SITE,
        range: { start: "2026-01-07", end: "2026-01-01" },
        limit: 5,
      }),
      "provider",
      SECRET,
    );
  });
});
