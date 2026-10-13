import type {
  Destination,
  MarketingFeedBrand,
  MarketingItem,
  MarketingItemFix,
} from "@hush/contracts";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { FeedPost } from "./FeedPost";
import { FeedReceipt } from "./FeedReceipt";
import { feedRowKind, receiptBadge } from "./lib/feed";
import type { FixPage } from "./lib/fix-pages";
import { FIX_KIND_NAMES, fixChosen, fixOf, fixPageResult } from "./lib/fix-pages";
import type { ItemActions } from "./lib/item-actions";
import type { SerpMode, SerpSide } from "./lib/serp";
import { charCount, siteIconSrc } from "./lib/serp";
import { SerpMeters, SerpModeSwitch, SerpPreview } from "./SerpPreview";

/** A fix's before and after in full, to copy: title and meta as text with their lengths, the rest as code. */
export function FixValues(props: { fix: Pick<MarketingItemFix, "kind" | "before" | "after"> }) {
  const text = () => props.fix.kind === "title" || props.fix.kind === "meta";
  const length = (value: string) => (text() ? ` · ${charCount(value)} characters` : "");
  return (
    <dl class="marketing-diff" data-code={text() ? undefined : ""}>
      <div>
        <dt>Before{length(props.fix.before)}</dt>
        <dd>
          <del>{props.fix.before}</del>
        </dd>
      </div>
      <div>
        <dt>After{length(props.fix.after)}</dt>
        <dd>
          <ins>{props.fix.after}</ins>
        </dd>
      </div>
    </dl>
  );
}

type PageSerpProps = {
  /** A page of fix rows from the ledger. */
  page: FixPage<MarketingItem>;
  botId: string;
  /** The product the results page may name the site after, on its own site. */
  brand?: MarketingFeedBrand | undefined;
  side: SerpSide;
  onSideChange?: ((side: SerpSide) => void) | undefined;
  mode?: SerpMode | undefined;
  /** Shows the lengths a results page cuts at, under the result. */
  meters?: boolean;
};

/**
 * A page of ledger fixes as a results page lists it, by the fixes card's own
 * rules (`fixPageResult`): Now is the page before its first fix, After with
 * every fix the owner kept; what a schema fix adds shows on After only.
 */
export function FixPageSerp(props: PageSerpProps) {
  const result = createMemo(() =>
    fixPageResult(
      props.page.fixes,
      { product: props.brand?.product, siteUrl: props.brand?.siteUrl ?? undefined },
      props.page.url,
    ),
  );
  return (
    <>
      <SerpPreview
        url={props.page.url}
        siteName={result().siteName}
        title={result().title}
        description={result().description}
        side={props.side}
        onSideChange={props.onSideChange}
        mode={props.mode}
        rich={props.side === "after" ? result().rich : null}
        iconSrc={siteIconSrc(props.botId, props.page.url)}
      />
      <Show when={props.meters}>
        <SerpMeters
          title={result().title?.[props.side]}
          description={result().description?.[props.side]}
        />
      </Show>
    </>
  );
}

/** Statuses a fix row has once it is done, or done with: no longer up to the owner. */
const SETTLED = new Set<MarketingItem["status"]>(["published", "draft", "removed", "failed"]);

export type FixResultProps = {
  page: FixPage<MarketingItem>;
  botId: string;
  brand?: MarketingFeedBrand | undefined;
  destinations: readonly Destination[];
  now: Date;
  timeZone: string;
  actions: ItemActions;
};

/**
 * A page's fixes in the item pane: the page as a results page lists it, Now
 * and After (After only once nothing waits), Desktop or Mobile, with the
 * lengths it cuts at; then each fix, oldest first, with its reason and its
 * text before and after. One that waits is the Feed's own row with the fix
 * in place of a post; one done is the Feed's receipt; one set aside says so.
 * An older row whose fix can't be read shows its text as it is.
 */
export function FixResult(props: FixResultProps) {
  const [mode, setMode] = createSignal<SerpMode>("desktop");
  const [side, setSide] = createSignal<SerpSide>("after");
  /** Some fix still waits on the owner, so Now and After both say something. */
  const open = () => props.page.fixes.some((item) => fixChosen(item) && !SETTLED.has(item.status));
  const shown = (): SerpSide => (open() ? side() : "after");
  return (
    <div class="cmo-fixes">
      <SerpModeSwitch mode={mode()} onModeChange={setMode} />
      <div class="cmo-fixes-result">
        <FixPageSerp
          page={props.page}
          botId={props.botId}
          brand={props.brand}
          side={shown()}
          onSideChange={open() ? setSide : undefined}
          mode={mode()}
          meters
        />
      </div>
      <ul class="cmo-fix-list">
        <For each={props.page.fixes}>{(item) => <FixRow item={item} shared={props} />}</For>
      </ul>
    </div>
  );
}

function FixRow(props: { item: MarketingItem; shared: FixResultProps }) {
  const change = createMemo(() => fixOf(props.item));
  const why = () => (props.item.fix?.why ? props.item.fix.why : null);
  const row = () => (fixChosen(props.item) ? feedRowKind(props.item) : "aside");
  const options = () => ({ now: props.shared.now, timeZone: props.shared.timeZone });
  const values = () => (
    <Show when={change()} fallback={<p class="cmo-fix-text">{props.item.body}</p>}>
      {(fix) => <FixValues fix={fix()} />}
    </Show>
  );
  return (
    <li class="cmo-fix" data-status={props.item.status}>
      <div class="marketing-item-head">
        <span class="marketing-fix-kind">{FIX_KIND_NAMES[change()?.kind ?? "other"]}</span>
      </div>
      <Show when={why()}>{(text) => <p class="cmo-fix-why">{text()}</p>}</Show>
      <Switch>
        <Match when={row() === "post"}>
          <ul class="cmo-feed-items">
            <FeedPost
              item={props.item}
              botId={props.shared.botId}
              brand={props.shared.brand}
              destinations={props.shared.destinations}
              timeZone={props.shared.timeZone}
              now={props.shared.now}
              actions={props.shared.actions}
              preview={change() ? values() : undefined}
            />
          </ul>
        </Match>
        <Match when={row() === "receipt"}>
          {values()}
          <ul class="cmo-feed-receipts">
            <FeedReceipt
              item={props.item}
              now={props.shared.now}
              timeZone={props.shared.timeZone}
              destinations={props.shared.destinations}
              actions={props.shared.actions}
            />
          </ul>
        </Match>
        <Match when={row() === "aside"}>
          {values()}
          <p class="spaces-status cmo-fix-status">{receiptBadge(props.item, options())}</p>
        </Match>
      </Switch>
    </li>
  );
}
