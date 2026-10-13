import type { MarketingFeedBrand, MarketingItem, PostFence } from "@hush/contracts";
import { Match, Show, Switch } from "solid-js";
import { FixPageSerp } from "./FixResult";
import { cmoBrand } from "./lib/cmo-brand";
import type { ContentEntry } from "./lib/cmo-space-view";
import { entryPlatform, shortDate } from "./lib/cmo-space-view";
import { isComment, platformOf, postBrand, previewPlatform } from "./lib/post-preview";
import { siteIconSrc } from "./lib/serp";
import { ChannelGlyph } from "./MarketingReview";
import { PlatformMark, PostPreview } from "./PostPreview";

export type CmoPreviewProps = {
  entry: ContentEntry;
  botId: string;
  /** Who the previews show as the author; the placeholder brand without one. */
  brand?: MarketingFeedBrand | undefined;
  now: Date;
  timeZone: string;
};

/** What an entry says, whichever kind it is. */
function textOf(entry: ContentEntry): { title: string; body: string } {
  if (entry.kind === "item") return { title: entry.item.title, body: entry.item.body };
  if (entry.kind === "fixes") return { title: entry.title, body: entry.lead.body };
  if (entry.kind === "draft") return { title: entry.draft.title, body: entry.draft.body };
  return { title: entry.article.title, body: entry.article.opening };
}

/**
 * A Library entry as it will show where it goes: a post as its network lays
 * it out (`PostPreview`, unchanged), an article page as its search result
 * and opening, a page's fixes as the page's search result after them
 * (`SerpPreview`, unchanged), and a plain card (title, then text) for what
 * has no network of its own: pull requests, video plans, outreach, a fix
 * whose change can't be read. A shipped post shows the day it went out where
 * a new one says "now".
 */
export function CmoPreview(props: CmoPreviewProps) {
  return (
    <Show
      when={props.entry.kind === "fixes" ? props.entry : null}
      fallback={<EntryPreview {...props} />}
    >
      {(fixes) => (
        <FixPageSerp page={fixes().page} botId={props.botId} brand={props.brand} side="after" />
      )}
    </Show>
  );
}

function EntryPreview(props: CmoPreviewProps) {
  const platform = () => entryPlatform(props.entry);
  const text = () => textOf(props.entry);
  const item = () => (props.entry.kind === "item" ? props.entry.item : null);
  const brand = () =>
    postBrand({ product: props.brand?.product, siteUrl: props.brand?.siteUrl ?? null });
  const iconSrc = () =>
    props.brand?.siteUrl ? siteIconSrc(props.botId, props.brand.siteUrl) : undefined;
  const timeLabel = () => {
    const shipped = item();
    return props.entry.group === "shipped" && shipped?.publishedAt
      ? shortDate(shipped.publishedAt, { now: props.now, timeZone: props.timeZone })
      : undefined;
  };
  const community = () => {
    const entry = props.entry;
    if (entry.kind === "item") return entry.item.community;
    return entry.kind === "draft" ? entry.draft.community : undefined;
  };
  return (
    <Show
      when={platform()}
      fallback={
        <div class="cmo-plain">
          <p class="cmo-plain-title">{text().title}</p>
          <p class="cmo-plain-body">{text().body}</p>
        </div>
      }
    >
      {(shown) => (
        <PostPreview
          platform={shown()}
          title={text().title}
          body={text().body}
          brand={brand()}
          iconSrc={iconSrc()}
          siteUrl={props.brand?.siteUrl}
          linkIconSrc={(url) => siteIconSrc(props.botId, url)}
          rule={item()?.rule}
          channel={props.entry.kind === "draft" ? props.entry.draft.channel : undefined}
          community={community()}
          comment={item() ? isComment(item()!) : false}
          timeLabel={timeLabel()}
        />
      )}
    </Show>
  );
}

/**
 * The entry's network as its letter tile (`PlatformMark`); a ledger channel's
 * glyph for the rest; a page for a draft whose label names no network.
 */
export function EntryMark(props: { entry: ContentEntry }) {
  const platform = () => entryPlatform(props.entry);
  return (
    <Switch
      fallback={
        <span class="channel-glyph" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M6.5 3.5h7l4 4v13h-11Z" />
            <path d="M13.5 3.5v4h4M9.5 12h5M9.5 15.5h3.5" />
          </svg>
        </span>
      }
    >
      <Match when={platform()}>{(shown) => <PlatformMark platform={shown()} />}</Match>
      <Match when={props.entry.kind === "item" ? props.entry.item : undefined}>
        {(item) => <ChannelGlyph channel={item().channel} />}
      </Match>
      <Match when={props.entry.kind === "fixes"}>
        <ChannelGlyph channel="site" />
      </Match>
      <Match when={props.entry.channel === "video"}>
        <ChannelGlyph channel="video" />
      </Match>
    </Switch>
  );
}

/**
 * A ledger row's mark, as the Library's card for it shows it: its network's
 * letter tile where its preview is that network's post, else its channel's
 * glyph.
 */
export function ItemMark(props: { item: MarketingItem }) {
  const platform = () => {
    const { kind, channel } = props.item;
    return kind === "fix" || kind === "pr" || kind === "video" || kind === "outreach"
      ? null
      : previewPlatform(channel);
  };
  return (
    <Show when={platform()} fallback={<ChannelGlyph channel={props.item.channel} />}>
      {(shown) => <PlatformMark platform={shown()} />}
    </Show>
  );
}

/**
 * A post block on a CMO Space page, previewed as the post it will be under
 * the CMO's brand; a block whose label names no network is a plain card. A
 * draft code kept from an approved card says so. The page's own markdown
 * styles stop at its edge (spaces.css `@scope`).
 */
export function PostBlock(props: { fence: PostFence; botId?: string | undefined }) {
  const brand = () => (props.botId ? cmoBrand(props.botId) : undefined);
  const platform = () => platformOf(props.fence.channel);
  const iconSrc = () => {
    const site = brand()?.siteUrl;
    return site && props.botId ? siteIconSrc(props.botId, site) : undefined;
  };
  return (
    <div class="cmo-post-block">
      <Show when={props.fence.status === "approved"}>
        <span class="marketing-badge cmo-post-block-badge">Approved</span>
      </Show>
      <Show
        when={platform()}
        fallback={
          <div class="cmo-plain">
            <p class="cmo-plain-title">{props.fence.title}</p>
            <p class="cmo-plain-body">{props.fence.body}</p>
          </div>
        }
      >
        {(shown) => (
          <PostPreview
            platform={shown()}
            title={props.fence.title}
            body={props.fence.body}
            brand={postBrand({ product: brand()?.product, siteUrl: brand()?.siteUrl ?? null })}
            iconSrc={iconSrc()}
            siteUrl={brand()?.siteUrl}
            linkIconSrc={(url) => (props.botId ? siteIconSrc(props.botId, url) : undefined)}
            channel={props.fence.channel}
            community={props.fence.community}
          />
        )}
      </Show>
    </div>
  );
}
