import type { MarketingFeedBrand } from "@hush/contracts";
import type { Accessor, Setter } from "solid-js";
import { createSignal } from "solid-js";
import { rpc } from "./rpc";

/*
 * Who a CMO's posts come from, as its Feed names it: the product of its
 * newest brief and its site. A task chat under the CMO holds neither, so its
 * previews ask the CMO's Feed for them rather than show a placeholder. Kept
 * in memory for the session, per CMO; nothing is stored.
 */

/** A brand still missing its product or its site is asked for again past this. */
export const CMO_BRAND_RETRY_MS = 60_000;

type Entry = {
  brand: Accessor<MarketingFeedBrand | undefined>;
  setBrand: Setter<MarketingFeedBrand | undefined>;
  /** When the last read started or a Feed handed the brand over; null before either. */
  at: number | null;
};

const entries = new Map<string, Entry>();

const sameBrand = (a: MarketingFeedBrand | undefined, b: MarketingFeedBrand | undefined) =>
  a?.product === b?.product && a?.siteUrl === b?.siteUrl;

const complete = (brand: MarketingFeedBrand | undefined) =>
  Boolean(brand?.product?.trim() && brand.siteUrl);

function entryOf(botId: string): Entry {
  const known = entries.get(botId);
  if (known) return known;
  const [brand, setBrand] = createSignal<MarketingFeedBrand | undefined>(undefined, {
    equals: sameBrand,
  });
  const entry: Entry = { brand, setBrand, at: null };
  entries.set(botId, entry);
  return entry;
}

/** A brand the CMO's Feed returned: the Feed keeps the chats' previews current. */
export function rememberCmoBrand(botId: string, brand: MarketingFeedBrand | undefined): void {
  if (!brand) return;
  const entry = entryOf(botId);
  entry.at = Date.now();
  entry.setBrand(brand);
}

/**
 * The CMO's brand, read from its Feed the first time a preview asks this
 * session; undefined until that read lands, or when it fails. A brand with
 * both product and site is kept; one missing either is read again after
 * `CMO_BRAND_RETRY_MS`, as the brief may have been written since.
 */
export function cmoBrand(botId: string): MarketingFeedBrand | undefined {
  const entry = entryOf(botId);
  const brand = entry.brand();
  const now = Date.now();
  if (!complete(brand) && (entry.at === null || now - entry.at >= CMO_BRAND_RETRY_MS)) {
    entry.at = now;
    rpc.feed
      .get({ botId })
      .then((feed) => rememberCmoBrand(botId, feed.brand))
      .catch(() => {});
  }
  return brand;
}

type BrandIdentity = { product?: string | undefined; siteUrl?: string | undefined };

/** A conversation's own product and site, with what it lacks from the CMO's brand. */
export function withCmoBrand<T extends BrandIdentity>(
  identity: T,
  brand: MarketingFeedBrand | undefined,
): T {
  const product = identity.product?.trim() ? undefined : brand?.product?.trim();
  const siteUrl = identity.siteUrl ? undefined : brand?.siteUrl;
  if (!product && !siteUrl) return identity;
  return { ...identity, ...(product ? { product } : {}), ...(siteUrl ? { siteUrl } : {}) };
}
