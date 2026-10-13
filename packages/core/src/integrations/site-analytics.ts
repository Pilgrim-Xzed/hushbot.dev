import type { SecretRef } from "../secret-vault.js";

/** Calendar days, `YYYY-MM-DD`, inclusive. */
export interface DateRange {
  start: string;
  end: string;
}

/** One aggregate row: a page URL, a query or a campaign, never a visitor. */
export interface AnalyticsRow {
  key: string;
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
  sessions?: number;
}

/** A measured property of the owner's: a Search Console site or a GA4 property. */
export interface AnalyticsSite {
  id: string;
  name: string;
  /** "search" rows come from Search Console, "traffic" rows from GA4. */
  kind: "search" | "traffic";
}

/**
 * Reads the owner's own search and traffic numbers, aggregates only: never
 * event-level rows. Every rejection is a DeliveryError.
 */
export interface SiteAnalytics {
  readonly provider: "google" | "fake";
  sites(connection: SecretRef): Promise<AnalyticsSite[]>;
  pages(input: {
    connection: SecretRef;
    site: string;
    range: DateRange;
    filter?: { page?: string; utmCampaign?: string };
  }): Promise<AnalyticsRow[]>;
  queries(input: {
    connection: SecretRef;
    site: string;
    range: DateRange;
    limit: number;
  }): Promise<AnalyticsRow[]>;
  inspect?(input: {
    connection: SecretRef;
    site: string;
    url: string;
  }): Promise<{ indexed: boolean; lastCrawl?: Date }>;
  /** One read call: the account's own name; returned, never stored. */
  label(connection: SecretRef): Promise<string | null>;
}
