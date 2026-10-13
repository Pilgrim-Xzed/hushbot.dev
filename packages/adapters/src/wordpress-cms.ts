import { escapeHtml } from "@hush/contracts";
import type {
  Article,
  CmsDestination,
  CmsPublisher,
  CmsReceipt,
  PageMeta,
  PublishStatus,
  SafeFetch,
  SecretRef,
  SecretVault,
} from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import * as z from "zod";
import type { ProviderResponse } from "./publisher-http.js";
import {
  createReceipts,
  deliveryFailureForStatus,
  expectOk,
  parseJson,
  providerFetch,
  providerJson,
  siteOrigin,
  verifyPublishedUrl,
} from "./publisher-http.js";

/**
 * A self-hosted WordPress site over its REST API with an application
 * password (the blob holds "login:password" and the https site URL). The
 * site is the one destination; a slug publishes once, so a retried delivery
 * finds the post it already made. SEO title and description reach Yoast or
 * Rank Math only through the Hush companion plugin, which exposes their
 * meta keys to REST; without it the owner sets them by hand. WordPress
 * renders a post's title and excerpt as HTML (unfiltered for an account
 * that may post unfiltered HTML), so both go out escaped: the words read
 * the same and no tag in them runs. Unpublish takes a post back to draft;
 * a post WordPress itself says it no longer has counts as done, while any
 * other 404 (a proxy, a moved site) is the provider's failure, so a take down
 * is never recorded for a post that may still be live.
 */
export const WORDPRESS_SITE_DESTINATION = "site";
export const WORDPRESS_FIELDS: CmsDestination["fields"] = [
  { id: "title", type: "text" },
  { id: "slug", type: "text" },
  { id: "content", type: "html" },
  { id: "excerpt", type: "text" },
  { id: "date", type: "datetime" },
];
/** The meta keys the companion plugin registers with show_in_rest. */
export const WORDPRESS_SEO_META = {
  title: ["_yoast_wpseo_title", "rank_math_title"],
  description: ["_yoast_wpseo_metadesc", "rank_math_description"],
} as const;
const POST_STATUSES = "publish,future,draft,pending,private";
const POST_ID = /^\d{1,20}$/;

const RootSchema = z.object({ name: z.string().max(200).optional() });
const PostSchema = z.object({
  id: z.number().int().min(1),
  link: z.string().optional(),
  status: z.string().max(40),
});
const PostsSchema = z.array(PostSchema);
const MeSchema = z.object({ name: z.string().max(200).optional() });
const MetaResponseSchema = z.object({ meta: z.record(z.string(), z.unknown()).optional() });
const ErrorSchema = z.object({ code: z.string().max(100) });
/** WordPress's own codes for a post it no longer serves: no such id, or already in the trash. */
const POST_GONE_CODES: ReadonlySet<string> = new Set([
  "rest_post_invalid_id",
  "rest_already_trashed",
]);

/** Whether WordPress itself answered that the post is gone; any other 404 or 410 is not that. */
function postGone(response: ProviderResponse): boolean {
  if (response.status !== 404 && response.status !== 410) return false;
  try {
    return POST_GONE_CODES.has(parseJson(ErrorSchema, response.text).code);
  } catch {
    return false;
  }
}

function postBody(article: Article, status?: PublishStatus): Record<string, unknown> {
  const body: Record<string, unknown> = {
    title: escapeHtml(article.title),
    slug: article.slug,
    content: article.body,
    ...(article.summary === undefined ? {} : { excerpt: escapeHtml(article.summary) }),
  };
  if (status === undefined) return body;
  if (status === "draft" || status === "publish") return { ...body, status };
  return { ...body, status: "future", date_gmt: status.at.toISOString().slice(0, 19) };
}

/**
 * Whether a post found by its slug is one this publish may stand on: any post
 * for a draft, but for a live or dated publish only a post already live or
 * scheduled, as the retry of that publish finds it. An owner's own draft, or
 * an article taken down, is never passed off as live.
 */
function foundAsAsked(found: string, status: PublishStatus): boolean {
  if (status === "draft") return true;
  return status === "publish" ? found === "publish" : found === "future" || found === "publish";
}

/** A link only when it is an https page the item schema accepts. */
function pageUrl(link: string | undefined): string | null {
  return link?.startsWith("https://") && link.length <= 500 ? link : null;
}

export function createWordPressCmsPublisher(options: {
  vault: SecretVault;
  safeFetch: SafeFetch;
  fetch?: typeof fetch;
}): CmsPublisher & Required<Pick<CmsPublisher, "unpublish">> {
  const fetcher = options.fetch ?? fetch;
  const receipts = createReceipts<CmsReceipt>();
  async function site(
    connection: SecretRef,
  ): Promise<{ base: string; auth: Record<string, string> }> {
    const blob = await readConnectionToken(options.vault, connection);
    if (!blob.accessToken.includes(":")) throw new DeliveryError("auth");
    return {
      base: `${siteOrigin(blob)}/wp-json`,
      auth: { Authorization: `Basic ${Buffer.from(blob.accessToken).toString("base64")}` },
    };
  }
  function requireSite(destination: string, remoteId?: string): void {
    if (destination !== WORDPRESS_SITE_DESTINATION) throw new DeliveryError("provider");
    if (remoteId !== undefined && !POST_ID.test(remoteId)) throw new DeliveryError("provider");
  }
  return {
    provider: "wordpress",
    async destinations(connection) {
      const { base, auth } = await site(connection);
      const root = await providerJson(
        fetcher,
        { method: "GET", url: `${base}/?_fields=name`, headers: auth },
        RootSchema,
      );
      return [
        {
          id: WORDPRESS_SITE_DESTINATION,
          name: root.name || "WordPress",
          fields: WORDPRESS_FIELDS,
        },
      ];
    },
    async publish({ connection, destination, article, status, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      requireSite(destination);
      const { base, auth } = await site(connection);
      const query = new URLSearchParams({
        slug: article.slug,
        status: POST_STATUSES,
        per_page: "1",
        _fields: "id,link,status",
      });
      const existing = await providerJson(
        fetcher,
        { method: "GET", url: `${base}/wp/v2/posts?${query}`, headers: auth },
        PostsSchema,
      );
      const found = existing[0];
      if (found && !foundAsAsked(found.status, status)) throw new DeliveryError("provider");
      const post =
        found ??
        (await providerJson(
          fetcher,
          {
            method: "POST",
            url: `${base}/wp/v2/posts`,
            headers: auth,
            body: postBody(article, status),
          },
          PostSchema,
        ));
      const receipt = { remoteId: String(post.id), url: pageUrl(post.link), status: post.status };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async update({ connection, destination, remoteId, article }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      const post = await providerJson(
        fetcher,
        {
          method: "PATCH",
          url: `${base}/wp/v2/posts/${remoteId}`,
          headers: auth,
          body: postBody(article),
        },
        PostSchema,
      );
      return { url: pageUrl(post.link) };
    },
    async updateMeta({ connection, destination, remoteId, meta }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      const values: Record<string, string> = {};
      for (const [field, keys] of Object.entries(WORDPRESS_SEO_META)) {
        const value = meta[field as keyof PageMeta];
        if (value === undefined) continue;
        for (const metaKey of keys) values[metaKey] = value;
      }
      if (Object.keys(values).length === 0) return "applied";
      const response = await providerFetch(fetcher, {
        method: "PATCH",
        url: `${base}/wp/v2/posts/${remoteId}`,
        headers: auth,
        body: { meta: values },
      });
      // Without the companion plugin the keys are unregistered: refused or silently dropped.
      if (response.status === 400) return "manual";
      const echoed = parseJson(MetaResponseSchema, expectOk(response).text).meta ?? {};
      return Object.keys(values).some((metaKey) => metaKey in echoed) ? "applied" : "manual";
    },
    async unpublish({ connection, destination, remoteId }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      const response = await providerFetch(fetcher, {
        method: "PATCH",
        url: `${base}/wp/v2/posts/${remoteId}`,
        headers: auth,
        body: { status: "draft" },
      });
      if (postGone(response)) return;
      const post = parseJson(PostSchema, expectOk(response).text);
      if (post.status !== "draft") throw new DeliveryError("provider");
    },
    verify({ url }) {
      return verifyPublishedUrl(options.safeFetch, url);
    },
    async label(connection) {
      const { base, auth } = await site(connection);
      const response = await providerFetch(fetcher, {
        method: "GET",
        url: `${base}/wp/v2/users/me?_fields=name`,
        headers: auth,
      });
      const failure = deliveryFailureForStatus(response.status);
      if (failure) throw new DeliveryError(failure);
      return parseJson(MeSchema, response.text).name || null;
    },
  };
}
