import { createHmac } from "node:crypto";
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
  base64Url,
  createReceipts,
  expectOk,
  parseJson,
  providerFetch,
  providerJson,
  siteOrigin,
  verifyPublishedUrl,
} from "./publisher-http.js";

/**
 * Ghost over the Admin API: the blob holds the integration's "id:secret"
 * key and the https site URL, and every request carries a short-lived JWT
 * signed with the secret, so the key itself never travels. The site is the
 * one destination; a slug publishes once; meta title and description are
 * native post fields, so updateMeta always applies. Every edit reads the
 * post's updated_at first, as Ghost's collision check asks. Unpublish takes
 * a post back to draft; a post Ghost itself answers NotFoundError for counts
 * as done, while any other 404 is the provider's failure, so a take down is
 * never recorded for a post that may still be live.
 */
export const GHOST_SITE_DESTINATION = "site";
export const GHOST_ACCEPT_VERSION = "v5.0";
export const GHOST_TOKEN_TTL_S = 300;
export const GHOST_FIELDS: CmsDestination["fields"] = [
  { id: "title", type: "text" },
  { id: "slug", type: "text" },
  { id: "html", type: "html" },
  { id: "custom_excerpt", type: "text" },
  { id: "feature_image", type: "url" },
  { id: "published_at", type: "datetime" },
];
const KEY = /^([a-f0-9]{1,64}):([a-f0-9]{2,128})$/i;
const POST_ID = /^[a-f0-9]{1,64}$/i;

const SiteSchema = z.object({ site: z.object({ title: z.string().max(200).optional() }) });
const PostSchema = z.object({
  id: z.string().regex(POST_ID),
  url: z.string().nullable().optional(),
  status: z.string().max(40),
  updated_at: z.string().optional(),
});
const PostsSchema = z.object({ posts: z.array(PostSchema).min(1) });
const ErrorsSchema = z.object({ errors: z.array(z.object({ type: z.string().max(100) })).min(1) });

/** Whether Ghost itself answered that the post is gone (404 NotFoundError); any other 404 is not. */
function postGone(response: ProviderResponse): boolean {
  if (response.status !== 404) return false;
  try {
    return parseJson(ErrorsSchema, response.text).errors.some(
      (error) => error.type === "NotFoundError",
    );
  } catch {
    return false;
  }
}

/** A five-minute Admin API token for the integration key, HS256 over the hex secret. */
export function ghostAdminToken(key: string, now: Date): string {
  const match = KEY.exec(key);
  if (!match) throw new DeliveryError("auth");
  const [, id, secret] = match;
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT", kid: id }));
  const iat = Math.floor(now.getTime() / 1000);
  const payload = base64Url(JSON.stringify({ iat, exp: iat + GHOST_TOKEN_TTL_S, aud: "/admin/" }));
  const signature = createHmac("sha256", Buffer.from(secret ?? "", "hex"))
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** Ghost keeps the title and excerpt as plain text (themes escape them), so they go as written. */
function postFields(article: Article, status?: PublishStatus): Record<string, unknown> {
  const post: Record<string, unknown> = {
    title: article.title,
    slug: article.slug,
    html: article.body,
    ...(article.summary === undefined ? {} : { custom_excerpt: article.summary }),
    ...(article.imageUrl === undefined ? {} : { feature_image: article.imageUrl }),
    ...(article.tags === undefined ? {} : { tags: article.tags.map((name) => ({ name })) }),
  };
  if (status === undefined) return post;
  if (status === "draft") return { ...post, status: "draft" };
  if (status === "publish") return { ...post, status: "published" };
  return { ...post, status: "scheduled", published_at: status.at.toISOString() };
}

/** A post found by its slug stands for a live or dated publish only when Ghost has it live or scheduled. */
function foundAsAsked(found: string, status: PublishStatus): boolean {
  if (status === "draft") return true;
  return status === "publish"
    ? found === "published"
    : found === "scheduled" || found === "published";
}

function pageUrl(link: string | null | undefined): string | null {
  return link?.startsWith("https://") && link.length <= 500 ? link : null;
}

export function createGhostCmsPublisher(options: {
  vault: SecretVault;
  safeFetch: SafeFetch;
  fetch?: typeof fetch;
  now?: () => Date;
}): CmsPublisher & Required<Pick<CmsPublisher, "unpublish">> {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const receipts = createReceipts<CmsReceipt>();
  async function site(
    connection: SecretRef,
  ): Promise<{ base: string; auth: Record<string, string> }> {
    const blob = await readConnectionToken(options.vault, connection);
    return {
      base: `${siteOrigin(blob)}/ghost/api/admin`,
      auth: {
        Authorization: `Ghost ${ghostAdminToken(blob.accessToken, now())}`,
        "Accept-Version": GHOST_ACCEPT_VERSION,
      },
    };
  }
  function requireSite(destination: string, remoteId?: string): void {
    if (destination !== GHOST_SITE_DESTINATION) throw new DeliveryError("provider");
    if (remoteId !== undefined && !POST_ID.test(remoteId)) throw new DeliveryError("provider");
  }
  /** The post as Ghost has it now, or null when Ghost says it no longer has it. */
  const current = async (base: string, auth: Record<string, string>, id: string) => {
    const response = await providerFetch(fetcher, {
      method: "GET",
      url: `${base}/posts/${id}/?fields=id,url,status,updated_at`,
      headers: auth,
    });
    if (postGone(response)) return null;
    return parseJson(PostsSchema, expectOk(response).text).posts[0]!;
  };
  const put = async (
    base: string,
    auth: Record<string, string>,
    id: string,
    fields: Record<string, unknown>,
    updatedAt: string | undefined,
    source: boolean,
  ) => {
    const result = await providerJson(
      fetcher,
      {
        method: "PUT",
        url: `${base}/posts/${id}/${source ? "?source=html" : ""}`,
        headers: auth,
        body: { posts: [{ ...fields, updated_at: updatedAt }] },
      },
      PostsSchema,
    );
    return result.posts[0]!;
  };
  const edit = async (
    base: string,
    auth: Record<string, string>,
    id: string,
    fields: Record<string, unknown>,
    source: boolean,
  ) => {
    const found = await current(base, auth, id);
    if (!found) throw new DeliveryError("provider");
    return put(base, auth, id, fields, found.updated_at, source);
  };
  return {
    provider: "ghost",
    async destinations(connection) {
      const { base, auth } = await site(connection);
      const result = await providerJson(
        fetcher,
        { method: "GET", url: `${base}/site/`, headers: auth },
        SiteSchema,
      );
      return [
        { id: GHOST_SITE_DESTINATION, name: result.site.title || "Ghost", fields: GHOST_FIELDS },
      ];
    },
    async publish({ connection, destination, article, status, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      requireSite(destination);
      const { base, auth } = await site(connection);
      const lookup = await providerFetch(fetcher, {
        method: "GET",
        url: `${base}/posts/slug/${encodeURIComponent(article.slug)}/?fields=id,url,status,updated_at`,
        headers: auth,
      });
      const found =
        lookup.status === 404
          ? await providerJson(
              fetcher,
              {
                method: "POST",
                url: `${base}/posts/?source=html`,
                headers: auth,
                body: { posts: [postFields(article, status)] },
              },
              PostsSchema,
            )
          : parseJson(PostsSchema, expectOk(lookup).text);
      const created = found.posts[0]!;
      if (lookup.status !== 404 && !foundAsAsked(created.status, status)) {
        throw new DeliveryError("provider");
      }
      const receipt = { remoteId: created.id, url: pageUrl(created.url), status: created.status };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async update({ connection, destination, remoteId, article }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      const edited = await edit(base, auth, remoteId, postFields(article), true);
      return { url: pageUrl(edited.url) };
    },
    async updateMeta({ connection, destination, remoteId, meta }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      await edit(
        base,
        auth,
        remoteId,
        {
          ...(meta.title === undefined ? {} : { meta_title: meta.title }),
          ...(meta.description === undefined ? {} : { meta_description: meta.description }),
        },
        false,
      );
      return "applied";
    },
    async unpublish({ connection, destination, remoteId }) {
      requireSite(destination, remoteId);
      const { base, auth } = await site(connection);
      const found = await current(base, auth, remoteId);
      if (!found || found.status === "draft") return;
      const saved = await put(base, auth, remoteId, { status: "draft" }, found.updated_at, false);
      if (saved.status !== "draft") throw new DeliveryError("provider");
    },
    verify({ url }) {
      return verifyPublishedUrl(options.safeFetch, url);
    },
    async label(connection) {
      const { base, auth } = await site(connection);
      const result = await providerJson(
        fetcher,
        { method: "GET", url: `${base}/site/`, headers: auth },
        SiteSchema,
      );
      return result.site.title || null;
    },
  };
}
