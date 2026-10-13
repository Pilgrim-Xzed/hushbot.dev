import type { DeliveryFailure } from "@hush/contracts";
import type {
  Article,
  CmsDestination,
  CmsPublisher,
  CmsReceipt,
  PageMeta,
  SecretRef,
  SecretVault,
} from "@hush/core";
import { DeliveryError, readConnectionToken } from "@hush/core";
import { createReceipts, sha256Hex } from "./publisher-http.js";

/**
 * In-memory CMS for tests and the development "fake" provider: one blog,
 * pages under https://fake.invalid/<slug>, a slug publishes once like a real
 * CMS. It reads the vault like a real adapter. Unpublish takes a page back
 * to draft, so its public URL then reads missing.
 */
export const FAKE_CMS_ORIGIN = "https://fake.invalid";
export const FAKE_BLOG_DESTINATION: CmsDestination = {
  id: "blog",
  name: "Fake blog",
  fields: [
    { id: "title", type: "PlainText" },
    { id: "slug", type: "PlainText" },
    { id: "body", type: "RichText" },
    { id: "summary", type: "PlainText" },
    { id: "image", type: "Image" },
  ],
};

export interface FakeCmsPage {
  remoteId: string;
  url: string;
  article: Article;
  status: string;
  meta: PageMeta | null;
  at: Date;
}

export interface FakeCmsPublisher extends CmsPublisher {
  readonly provider: "fake";
  /** Takes a page back to draft and records it. A page the blog no longer has counts as done. */
  unpublish: NonNullable<CmsPublisher["unpublish"]>;
  /** `unpublished` lists every id taken down through `unpublish`, in call order. */
  inspect(): { pages: FakeCmsPage[]; unpublished: string[] };
  /** The site now answers 404 for this page, as if someone deleted it. */
  markRemoved(remoteId: string): void;
  failNext(reason: DeliveryFailure): void;
}

export function fakePageUrl(slug: string): string {
  return `${FAKE_CMS_ORIGIN}/${encodeURIComponent(slug)}`;
}

export function createFakeCmsPublisher(options: {
  vault: SecretVault;
  now?: () => Date;
}): FakeCmsPublisher {
  const now = options.now ?? (() => new Date());
  const pages = new Map<string, FakeCmsPage>();
  const removed = new Set<string>();
  const unpublished: string[] = [];
  const receipts = createReceipts<CmsReceipt>();
  let pendingFailure: DeliveryFailure | null = null;
  async function call(connection: SecretRef): Promise<void> {
    await readConnectionToken(options.vault, connection);
    if (pendingFailure) {
      const reason = pendingFailure;
      pendingFailure = null;
      throw new DeliveryError(reason);
    }
  }
  function requireBlog(destination: string): string {
    if (destination !== FAKE_BLOG_DESTINATION.id) throw new DeliveryError("provider");
    return destination;
  }
  function page(destination: string, remoteId: string): FakeCmsPage {
    requireBlog(destination);
    const found = pages.get(remoteId);
    if (!found || removed.has(remoteId)) throw new DeliveryError("provider");
    return found;
  }
  return {
    provider: "fake",
    async destinations(connection) {
      await call(connection);
      return [FAKE_BLOG_DESTINATION];
    },
    async publish({ connection, destination, article, status, idempotencyKey }) {
      const known = receipts.get(idempotencyKey);
      if (known) return known;
      await call(connection);
      const blog = requireBlog(destination);
      const remoteId = sha256Hex(`${blog}:${article.slug}`).slice(0, 16);
      const state = status === "draft" ? "draft" : status === "publish" ? "publish" : "scheduled";
      const existing = pages.get(remoteId);
      // Like a real CMS adapter: never passes off a draft page (or one taken down) as live.
      if (existing && state !== "draft" && existing.status === "draft") {
        throw new DeliveryError("provider");
      }
      const stored: FakeCmsPage = existing ?? {
        remoteId,
        url: fakePageUrl(article.slug),
        article,
        status: state,
        meta: null,
        at: now(),
      };
      pages.set(remoteId, stored);
      const receipt = { remoteId, url: stored.url, status: stored.status };
      receipts.set(idempotencyKey, receipt);
      return receipt;
    },
    async update({ connection, destination, remoteId, article }) {
      await call(connection);
      const stored = page(destination, remoteId);
      stored.article = article;
      return { url: stored.url };
    },
    async updateMeta({ connection, destination, remoteId, meta }) {
      await call(connection);
      page(destination, remoteId).meta = meta;
      return "applied";
    },
    async unpublish({ connection, destination, remoteId }) {
      await call(connection);
      requireBlog(destination);
      const found = pages.get(remoteId);
      if (found && !removed.has(remoteId)) found.status = "draft";
      unpublished.push(remoteId);
    },
    async verify({ url }) {
      const found = [...pages.values()].find((entry) => entry.url === url);
      if (!found || removed.has(found.remoteId) || unpublished.includes(found.remoteId)) {
        return { state: "missing" };
      }
      return { state: "live", title: found.article.title };
    },
    async label(connection) {
      await call(connection);
      return FAKE_BLOG_DESTINATION.name;
    },
    inspect() {
      return { pages: [...pages.values()], unpublished: [...unpublished] };
    },
    markRemoved(remoteId) {
      removed.add(remoteId);
    },
    failNext(reason) {
      pendingFailure = reason;
    },
  };
}
