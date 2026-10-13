import type {
  Article,
  CmsDestination,
  CmsPublisher,
  CmsReceipt,
  FieldMapping,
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
 * Webflow CMS collections over API v2 with a site token (cms:write) or an
 * OAuth token. Every collection of every site the token reaches is a
 * destination, with its fields so the owner maps title, slug, body, summary
 * and image; the defaults match Webflow's blog template. Items are created
 * as drafts and published to the live site only when asked. Webflow has no
 * schedule, so a dated publish stays a draft. Public URLs are not known to
 * the API, so receipts carry none. Unpublish removes an item from the live
 * site, and Webflow marks it a draft, so a later site publish leaves it
 * off; an item Webflow itself answers not found for counts as done, while
 * any other 404 is the provider's failure, so a take down is never recorded
 * for an item that may still be live.
 */
export const WEBFLOW_API_ORIGIN = "https://api.webflow.com/v2";
export const WEBFLOW_DEFAULT_MAPPING: Required<FieldMapping> = {
  title: "name",
  slug: "slug",
  body: "post-body",
  summary: "post-summary",
  image: "main-image",
};
const SITES_MAX = 20;
const COLLECTIONS_MAX = 20;
const FIELDS_MAX = 40;
const ID = /^[a-f0-9]{1,64}$/i;

const SitesSchema = z.object({
  sites: z.array(z.object({ id: z.string().regex(ID), displayName: z.string().max(200) })),
});
const CollectionsSchema = z.object({
  collections: z.array(z.object({ id: z.string().regex(ID), displayName: z.string().max(200) })),
});
const CollectionSchema = z.object({
  fields: z.array(z.object({ slug: z.string().min(1).max(64), type: z.string().min(1).max(32) })),
});
const ItemSchema = z.object({ id: z.string().regex(ID), isDraft: z.boolean().optional() });
const ItemsSchema = z.object({ items: z.array(ItemSchema) });
const ErrorSchema = z.object({ code: z.string().max(100) });

/** Whether Webflow itself answered that the live item is gone (404 `resource_not_found`). */
function itemGone(response: ProviderResponse): boolean {
  if (response.status !== 404) return false;
  try {
    return parseJson(ErrorSchema, response.text).code === "resource_not_found";
  } catch {
    return false;
  }
}

/** The name field is Webflow's PlainText (escaped on render), so the title goes as written. */
function fieldData(article: Article, mapping: FieldMapping): Record<string, unknown> {
  const field = (name: keyof FieldMapping) => mapping[name] ?? WEBFLOW_DEFAULT_MAPPING[name];
  return {
    [field("title")]: article.title,
    [field("slug")]: article.slug,
    [field("body")]: article.body,
    ...(article.summary === undefined ? {} : { [field("summary")]: article.summary }),
    ...(article.imageUrl === undefined ? {} : { [field("image")]: { url: article.imageUrl } }),
  };
}

export function createWebflowCmsPublisher(options: {
  vault: SecretVault;
  safeFetch: SafeFetch;
  fetch?: typeof fetch;
}): CmsPublisher & Required<Pick<CmsPublisher, "unpublish">> {
  const fetcher = options.fetch ?? fetch;
  const receipts = createReceipts<CmsReceipt>();
  async function headers(connection: SecretRef): Promise<Record<string, string>> {
    const blob = await readConnectionToken(options.vault, connection);
    return { Authorization: `Bearer ${blob.accessToken}` };
  }
  /** The collection to write to. */
  async function collection(
    connection: SecretRef,
    destination: string,
  ): Promise<{ auth: Record<string, string>; base: string }> {
    if (!ID.test(destination)) throw new DeliveryError("provider");
    return {
      auth: await headers(connection),
      base: `${WEBFLOW_API_ORIGIN}/collections/${destination}`,
    };
  }
  const get = <T>(auth: Record<string, string>, path: string, schema: z.ZodType<T>) =>
    providerJson(
      fetcher,
      { method: "GET", url: `${WEBFLOW_API_ORIGIN}${path}`, headers: auth },
      schema,
    );
  return {
    provider: "webflow",
    async destinations(connection) {
      const auth = await headers(connection);
      const { sites } = await get(auth, "/sites", SitesSchema);
      const destinations: CmsDestination[] = [];
      for (const site of sites.slice(0, SITES_MAX)) {
        const { collections } = await get(auth, `/sites/${site.id}/collections`, CollectionsSchema);
        for (const collection of collections) {
          if (destinations.length >= COLLECTIONS_MAX) return destinations;
          const detail = await get(auth, `/collections/${collection.id}`, CollectionSchema);
          destinations.push({
            id: collection.id,
            name: `${site.displayName} / ${collection.displayName}`.slice(0, 120),
            fields: detail.fields
              .slice(0, FIELDS_MAX)
              .map((field) => ({ id: field.slug, type: field.type })),
          });
        }
      }
      return destinations;
    },
    async publish({ connection, destination, article, mapping, status, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      const { auth, base } = await collection(connection, destination);
      const query = new URLSearchParams({ slug: article.slug, limit: "1" });
      const { items } = await providerJson(
        fetcher,
        { method: "GET", url: `${base}/items?${query}`, headers: auth },
        ItemsSchema,
      );
      const live = status === "publish";
      const found = items[0];
      // Live, only an item staged to go live (as a retry finds its own): never an owner's
      // draft, or one taken down, which Webflow keeps as a draft.
      if (found && live && found.isDraft !== false) throw new DeliveryError("provider");
      const item =
        found ??
        (await providerJson(
          fetcher,
          {
            method: "POST",
            url: `${base}/items`,
            headers: auth,
            body: { isArchived: false, isDraft: !live, fieldData: fieldData(article, mapping) },
          },
          ItemSchema,
        ));
      if (live) {
        expectOk(
          await providerFetch(fetcher, {
            method: "POST",
            url: `${base}/items/publish`,
            headers: auth,
            body: { itemIds: [item.id] },
          }),
        );
      }
      const receipt = { remoteId: item.id, url: null, status: live ? "publish" : "draft" };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async update({ connection, destination, remoteId, article, mapping }) {
      if (!ID.test(remoteId)) throw new DeliveryError("provider");
      const { auth, base } = await collection(connection, destination);
      await providerJson(
        fetcher,
        {
          method: "PATCH",
          url: `${base}/items/${remoteId}`,
          headers: auth,
          body: { fieldData: fieldData(article, mapping) },
        },
        ItemSchema,
      );
      return { url: null };
    },
    async updateMeta() {
      return "manual";
    },
    async unpublish({ connection, destination, remoteId }) {
      if (!ID.test(remoteId)) throw new DeliveryError("provider");
      const { auth, base } = await collection(connection, destination);
      const response = await providerFetch(fetcher, {
        method: "DELETE",
        url: `${base}/items/${remoteId}/live`,
        headers: auth,
      });
      if (!itemGone(response)) expectOk(response);
    },
    verify({ url }) {
      return verifyPublishedUrl(options.safeFetch, url);
    },
    async label(connection) {
      const { sites } = await get(await headers(connection), "/sites", SitesSchema);
      return sites[0]?.displayName ?? null;
    },
  };
}
