import type { MarketingItem } from "./marketing-items.js";
import { marketingItemUrl, REDDIT_COMMUNITY } from "./marketing-items.js";
import { splitXThread } from "./x-thread.js";

/*
 * Where the owner posts an item by hand: the network's own composer or the
 * thread it answers, opened in their browser after the text the page lacks is
 * on the clipboard. Only https pages on the networks themselves; nothing here
 * names an account. Opened on the owner's device or, by the server, on the
 * bot's screen; built from validated ledger fields only (the item's channel,
 * body, community, title, rule and a bounded Reddit thread id).
 */

/**
 * A network page the Feed may open, the button's words, and what goes on the
 * clipboard first: the text the page does not already hold, empty when it
 * holds all of it (X's composer opens with the first post written in).
 */
export type OpenTarget = { url: string; label: string; copy: string };

const HOSTS: ReadonlySet<string> = new Set([
  "x.com",
  "linkedin.com",
  "www.linkedin.com",
  "reddit.com",
  "www.reddit.com",
]);

/** True for an https page on X, LinkedIn or Reddit, with no credentials in it. */
export function isOpenableTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/** encodeURIComponent leaves !'()* raw; a quote would end the launcher's single-quoted literal. */
function intentText(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const SUBREDDIT = /\br\/([A-Za-z0-9_]{2,21})\b/;

/** The item's community, or one its title or rule names ("r/SaaS"); null when none does. */
export function communityOf(item: Pick<MarketingItem, "community" | "title" | "rule">) {
  if (item.community && REDDIT_COMMUNITY.test(item.community)) return item.community;
  for (const text of [item.title, item.rule]) {
    const match = text ? SUBREDDIT.exec(text) : null;
    if (match) return `r/${match[1]}`;
  }
  return null;
}

function target(
  item: Pick<MarketingItem, "channel" | "kind" | "body" | "title" | "rule" | "community">,
  inReplyTo: string | undefined,
): OpenTarget | null {
  switch (item.channel) {
    case "x": {
      // Pasting the whole body into a composer holding post 1 would say it twice.
      const [first = "", ...rest] = splitXThread(item.body);
      return {
        url: `https://x.com/intent/post?text=${intentText(first)}`,
        label: "Open X",
        copy: rest.join("\n\n"),
      };
    }
    case "linkedin":
      return { url: "https://www.linkedin.com/feed/", label: "Open LinkedIn", copy: item.body };
    case "reddit": {
      if (inReplyTo) {
        const url = marketingItemUrl({ channel: "reddit", remoteId: inReplyTo });
        return url ? { url, label: "Open thread", copy: item.body } : null;
      }
      if (item.kind !== "post") return null;
      const community = communityOf(item);
      return community
        ? {
            url: `https://www.reddit.com/${community}/submit`,
            label: `Open ${community}`,
            copy: item.body,
          }
        : null;
    }
    default:
      return null;
  }
}

/**
 * The page the owner posts an item on: X's composer with the first post
 * filled in (the rest of a thread to paste), LinkedIn's feed, a subreddit's
 * submit page, or the Reddit thread a comment answers, each with the whole
 * text to paste. Null where no network page fits.
 */
export function openTarget(
  item: Pick<
    MarketingItem,
    "channel" | "kind" | "body" | "title" | "rule" | "community" | "inReplyTo"
  >,
): OpenTarget | null {
  const found = target(item, item.inReplyTo);
  return found && isOpenableTarget(found.url) ? found : null;
}
