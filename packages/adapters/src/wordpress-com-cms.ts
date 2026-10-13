import { escapeHtml } from "@hush/contracts";
import type {
  Article,
  CmsDestination,
  CmsPublisher,
  CmsReceipt,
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
  expectOk,
  parseJson,
  providerFetch,
  providerJson,
  verifyPublishedUrl,
} from "./publisher-http.js";

/**
 * WordPress.com and Jetpack sites over the public REST API with the
 * connection's OAuth2 token (posts media). Each site the token reaches is a
 * destination; a slug publishes once. SEO meta has no REST path here, so it
 * stays manual. Titles and excerpts are HTML here as on any WordPress, so
 * both go out escaped. Unpublish takes a post back to draft; a post the API
 * itself calls unknown counts as done, while any other 404 is the provider's
 * failure, so a take down is never recorded for a post that may be live.
 */
export const WORDPRESS_COM_API_ORIGIN = "https://public-api.wordpress.com/rest/v1.1";
export const WORDPRESS_COM_FIELDS: CmsDestination["fields"] = [
  { id: "title", type: "text" },
  { id: "slug", type: "text" },
  { id: "content", type: "html" },
  { id: "excerpt", type: "text" },
  { id: "date", type: "datetime" },
];
const SITE_ID = /^\d{1,20}$/;
const POST_ID = /^\d{1,20}$/;

const SitesSchema = z.object({
  sites: z
    .array(z.object({ ID: z.number().int().min(1), name: z.string().max(200).optional() }))
    .max(200),
});
const PostSchema = z.object({
  ID: z.number().int().min(1),
  URL: z.string().optional(),
  status: z.string().max(40),
});
const MeSchema = z.object({ display_name: z.string().max(200).optional() });
const ErrorSchema = z.object({ error: z.string().max(100) });

/** Whether the API itself answered that the post is gone (404 `unknown_post`); any other 404 is not. */
function postGone(response: ProviderResponse): boolean {
  if (response.status !== 404) return false;
  try {
    return parseJson(ErrorSchema, response.text).error === "unknown_post";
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
  return { ...body, status: "future", date: status.at.toISOString() };
}

/** As on WordPress: a post found by its slug stands for a live or dated publish only when it is live or scheduled. */
function foundAsAsked(found: string, status: PublishStatus): boolean {
  if (status === "draft") return true;
  return status === "publish" ? found === "publish" : found === "future" || found === "publish";
}

function pageUrl(link: string | undefined): string | null {
  return link?.startsWith("https://") && link.length <= 500 ? link : null;
}

export function createWordPressComCmsPublisher(options: {
  vault: SecretVault;
  safeFetch: SafeFetch;
  fetch?: typeof fetch;
}): CmsPublisher & Required<Pick<CmsPublisher, "unpublish">> {
  const fetcher = options.fetch ?? fetch;
  const receipts = createReceipts<CmsReceipt>();
  async function session(
    connection: SecretRef,
    destination: string,
  ): Promise<{ auth: Record<string, string>; base: string }> {
    const blob = await readConnectionToken(options.vault, connection);
    if (!SITE_ID.test(destination)) throw new DeliveryError("provider");
    return {
      auth: { Authorization: `Bearer ${blob.accessToken}` },
      base: `${WORDPRESS_COM_API_ORIGIN}/sites/${destination}`,
    };
  }
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return { Authorization: `Bearer ${blob.accessToken}` };
  }
  return {
    provider: "wordpress_com",
    async destinations(connection) {
      const result = await providerJson(
        fetcher,
        {
          method: "GET",
          url: `${WORDPRESS_COM_API_ORIGIN}/me/sites?fields=ID,name`,
          headers: await headers(connection),
        },
        SitesSchema,
      );
      return result.sites.map((site) => ({
        id: String(site.ID),
        name: site.name || `Site ${site.ID}`,
        fields: WORDPRESS_COM_FIELDS,
      }));
    },
    async publish({ connection, destination, article, status, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      const { auth, base } = await session(connection, destination);
      const lookup = await providerFetch(fetcher, {
        method: "GET",
        url: `${base}/posts/slug:${encodeURIComponent(article.slug)}?fields=ID,URL,status`,
        headers: auth,
      });
      const post =
        lookup.status === 404
          ? await providerJson(
              fetcher,
              {
                method: "POST",
                url: `${base}/posts/new`,
                headers: auth,
                body: postBody(article, status),
              },
              PostSchema,
            )
          : parseJson(PostSchema, expectOk(lookup).text);
      if (lookup.status !== 404 && !foundAsAsked(post.status, status)) {
        throw new DeliveryError("provider");
      }
      const receipt = { remoteId: String(post.ID), url: pageUrl(post.URL), status: post.status };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async update({ connection, destination, remoteId, article }) {
      if (!POST_ID.test(remoteId)) throw new DeliveryError("provider");
      const { auth, base } = await session(connection, destination);
      const post = await providerJson(
        fetcher,
        {
          method: "POST",
          url: `${base}/posts/${remoteId}`,
          headers: auth,
          body: postBody(article),
        },
        PostSchema,
      );
      return { url: pageUrl(post.URL) };
    },
    async updateMeta() {
      return "manual";
    },
    async unpublish({ connection, destination, remoteId }) {
      if (!POST_ID.test(remoteId)) throw new DeliveryError("provider");
      const { auth, base } = await session(connection, destination);
      const response = await providerFetch(fetcher, {
        method: "POST",
        url: `${base}/posts/${remoteId}`,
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
      const me = await providerJson(
        fetcher,
        {
          method: "GET",
          url: `${WORDPRESS_COM_API_ORIGIN}/me?fields=display_name`,
          headers: await headers(connection),
        },
        MeSchema,
      );
      return me.display_name || null;
    },
  };
}
