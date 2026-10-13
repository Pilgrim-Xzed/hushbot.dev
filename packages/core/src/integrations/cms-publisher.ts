import type { SecretRef } from "../secret-vault.js";

/** What a CMS receives: `body` is HTML; the rest map onto the destination's fields. */
export interface Article {
  title: string;
  slug: string;
  body: string;
  summary?: string;
  imageUrl?: string;
  tags?: string[];
}

export type ArticleField = "title" | "slug" | "body" | "summary" | "image";
/** Article field → the destination's field id; absent entries use the adapter's default. */
export type FieldMapping = Partial<Record<ArticleField, string>>;

/** Search-engine title and description of a page. */
export interface PageMeta {
  title?: string;
  description?: string;
}

export type PublishStatus = "draft" | "publish" | { at: Date };

/** A collection, blog, database or site the connection can write to, as the provider names it. */
export interface CmsDestination {
  id: string;
  name: string;
  fields: { id: string; type: string }[];
}

export interface CmsReceipt {
  remoteId: string;
  url: string | null;
  status: string;
}

/**
 * Publishes articles to one CMS through its official API. `destination` is
 * the target id `destinations()` listed, because some CMSs publish into one
 * collection of many; site-wide ones ignore it. Every rejection is a
 * DeliveryError.
 */
export interface CmsPublisher {
  readonly provider:
    | "wordpress"
    | "wordpress_com"
    | "webflow"
    | "ghost"
    | "framer"
    | "shopify"
    | "notion"
    | "wix"
    | "sanity"
    | "repo"
    | "fake";
  destinations(connection: SecretRef): Promise<CmsDestination[]>;
  publish(input: {
    connection: SecretRef;
    destination: string;
    article: Article;
    mapping: FieldMapping;
    status: PublishStatus;
    idempotencyKey: string;
  }): Promise<CmsReceipt>;
  update(input: {
    connection: SecretRef;
    destination: string;
    remoteId: string;
    article: Article;
    mapping: FieldMapping;
  }): Promise<{ url: string | null }>;
  /** "applied" when the CMS (or a companion plugin) took the meta; "manual" when the owner must set it. */
  updateMeta?(input: {
    connection: SecretRef;
    destination: string;
    remoteId: string;
    meta: PageMeta;
  }): Promise<"applied" | "manual">;
  /**
   * Puts a live article back to draft (the owner's Take down). Live articles
   * under autopilot need it: only providers in UNPUBLISH_PROVIDERS have it.
   * Every rejection is a DeliveryError.
   */
  unpublish?(input: {
    connection: SecretRef;
    destination: string;
    remoteId: string;
  }): Promise<void>;
  /** A public fetch of the page through the SSRF guard; no credential involved. */
  verify(input: {
    url: string;
  }): Promise<{ state: "live" | "missing" | "unknown"; title?: string }>;
  /** One read call: the provider's own name for the account or site; returned, never stored. */
  label(connection: SecretRef): Promise<string | null>;
}
