import type { DeliveryFailure } from "@hush/contracts";
import type {
  AnalyticsRow,
  AnalyticsSite,
  AuditResult,
  SecretRef,
  SecretVault,
  SiteAnalytics,
  SiteAudit,
} from "@hush/core";
import { DeliveryError, parseAllowedUrl, readConnectionToken, UnsafeUrlError } from "@hush/core";

/**
 * Deterministic analytics and audit for tests and offline development:
 * one Search Console site, one GA4 property, rows that depend only on the
 * inputs. Aggregates only, like the real thing.
 */
export const FAKE_SEARCH_SITE: AnalyticsSite = {
  id: "sc-domain:fake.invalid",
  name: "fake.invalid",
  kind: "search",
};
export const FAKE_TRAFFIC_SITE: AnalyticsSite = {
  id: "properties/1",
  name: "Fake property",
  kind: "traffic",
};
const FAKE_PAGES = ["https://fake.invalid/", "https://fake.invalid/blog/hello"];

export interface FakeSiteAnalytics extends SiteAnalytics {
  readonly provider: "fake";
  failNext(reason: DeliveryFailure): void;
}

export function createFakeSiteAnalytics(options: { vault: SecretVault }): FakeSiteAnalytics {
  let pendingFailure: DeliveryFailure | null = null;
  async function call(connection: SecretRef): Promise<void> {
    await readConnectionToken(options.vault, connection);
    if (pendingFailure) {
      const reason = pendingFailure;
      pendingFailure = null;
      throw new DeliveryError(reason);
    }
  }
  const days = (range: { start: string; end: string }) =>
    Math.max(1, Math.round((Date.parse(range.end) - Date.parse(range.start)) / 86_400_000) + 1);
  return {
    provider: "fake",
    async sites(connection) {
      await call(connection);
      return [FAKE_SEARCH_SITE, FAKE_TRAFFIC_SITE];
    },
    async pages({ connection, site, range, filter }) {
      await call(connection);
      const span = days(range);
      if (site === FAKE_TRAFFIC_SITE.id) {
        if (filter?.utmCampaign)
          return [{ key: `/?utm_campaign=${filter.utmCampaign}`, sessions: span * 2 }];
        const rows: AnalyticsRow[] = FAKE_PAGES.map((page, index) => ({
          key: new URL(page).pathname,
          sessions: span * (10 - index * 3),
        }));
        return filter?.page ? rows.filter((row) => row.key === filter.page) : rows;
      }
      if (site !== FAKE_SEARCH_SITE.id) throw new DeliveryError("provider");
      const rows: AnalyticsRow[] = FAKE_PAGES.map((page, index) => ({
        key: page,
        clicks: span * (5 - index * 2),
        impressions: span * (80 - index * 20),
        ctr: 0.0625,
        position: 4.2 + index,
      }));
      if (filter?.utmCampaign) return rows.slice(0, 1);
      return filter?.page ? rows.filter((row) => row.key === filter.page) : rows;
    },
    async queries({ connection, site, range, limit }) {
      await call(connection);
      if (site !== FAKE_SEARCH_SITE.id) throw new DeliveryError("provider");
      const span = days(range);
      return ["fake blog", "hush bots", "quiet software"].slice(0, limit).map((key, index) => ({
        key,
        clicks: span * (3 - index),
        impressions: span * (40 - index * 10),
        ctr: 0.075,
        position: 3 + index,
      }));
    },
    async inspect({ connection, site, url }) {
      await call(connection);
      if (site !== FAKE_SEARCH_SITE.id) throw new DeliveryError("provider");
      return FAKE_PAGES.includes(url)
        ? { indexed: true, lastCrawl: new Date("2026-01-01T00:00:00.000Z") }
        : { indexed: false };
    },
    async label(connection) {
      await call(connection);
      return FAKE_SEARCH_SITE.name;
    },
    failNext(reason) {
      pendingFailure = reason;
    },
  };
}

export interface FakeSiteAudit extends SiteAudit {
  failNext(reason: DeliveryFailure): void;
}

export function createFakeSiteAudit(options: { now?: () => Date } = {}): FakeSiteAudit {
  const now = options.now ?? (() => new Date());
  let pendingFailure: DeliveryFailure | null = null;
  return {
    async audit({ url, strategy }): Promise<AuditResult> {
      if (!parseAllowedUrl(url)) throw new UnsafeUrlError();
      if (pendingFailure) {
        const reason = pendingFailure;
        pendingFailure = null;
        throw new DeliveryError(reason);
      }
      const mobile = strategy === "mobile";
      return {
        lcpMs: mobile ? 2400 : 1500,
        cls: 0.05,
        inp: mobile ? 180 : 120,
        scores: {
          performance: mobile ? 82 : 94,
          seo: 96,
          accessibility: 90,
          "best-practices": 92,
        },
        issues: [
          {
            id: "render-blocking-resources",
            title: "Eliminate render-blocking resources",
            score: 0.5,
            displayValue: "Potential savings of 300 ms",
          },
        ],
        at: now(),
      };
    },
    failNext(reason) {
      pendingFailure = reason;
    },
  };
}
