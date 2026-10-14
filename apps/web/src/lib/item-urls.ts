import type { MarketingItem, MarketingItemChannel, MarketingItemPath } from "@hush/contracts";
import { marketingItemUrl } from "@hush/contracts";

/*
 * Where a ledger item lives and how it is named on screen. The URL rules are
 * the contract's; the words are the web's.
 */
export { marketingItemUrl };

/**
 * A link the browser may open from here: http(s) only. A card's page URL and a
 * site item's URL are the model's words, and the contract's URL check lets
 * other schemes through; null keeps the text a text.
 */
export function httpHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** Where an item lives, when the browser may open it. */
export function itemHref(
  item: Pick<MarketingItem, "channel"> & Partial<Pick<MarketingItem, "remoteId" | "url">>,
): string | null {
  return httpHref(marketingItemUrl(item));
}

/** The channel's name as the owner reads it. */
export const CHANNEL_NAMES: Record<MarketingItemChannel, string> = {
  x: "X",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  hacker_news: "Hacker News",
  site: "Site",
  cms: "CMS",
  repo: "Repo",
  video: "Video",
  mail: "Mail",
};

export function channelName(channel: MarketingItemChannel): string {
  return CHANNEL_NAMES[channel];
}

/** How an item leaves: the owner's hands, the bot's browser, or an adapter. */
export const PATH_NAMES: Record<MarketingItemPath, string> = {
  handoff: "You post it",
  browser: "Bot posts it",
  api: "Connected app",
};

export function pathName(path: MarketingItemPath): string {
  return PATH_NAMES[path];
}

/** "$0.12" from an estimate in cents; null for nothing to show. */
export function formatCents(cents: number | undefined): string | null {
  if (cents === undefined) return null;
  return `$${(cents / 100).toFixed(2)}`;
}
