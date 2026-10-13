import { createMemo, Match, Show, Switch } from "solid-js";
import { CmoPreview } from "./CmoPreview";
import { ExpandGlyph } from "./expand-glyph";
import { FeedPost } from "./FeedPost";
import { FeedReceipt } from "./FeedReceipt";
import { FixResult } from "./FixResult";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { ContentEntry } from "./lib/cmo-space-view";
import {
  CONTENT_CHANNEL_NAMES,
  CONTENT_GROUP_NAMES,
  consentLine,
  metaLine,
} from "./lib/cmo-space-view";
import { feedRowKind } from "./lib/feed";
import { effectiveTimeZone } from "./lib/time-zone";
import { BackGlyph, LoadingState } from "./SpacesParts";
import { textButton } from "./ui";

export type CmoItemPaneProps = {
  /** The entry's key (`item:{id}`, `draft:{id}`, `article:{pageId}`, `fixes:{pageKey}`). */
  itemKey: string;
  data: CmoSpaceData;
  botId: string;
  /** The Space's name, for the breadcrumb. */
  spaceName: string | null;
  expanded: boolean;
  onExpand: () => void;
  /** Back to the Library, focus on the entry's card. */
  onBack: () => void;
  /** The breadcrumb's All: every space. */
  onAll: () => void;
  /** Opens a page of the Space in Preview, closing the pane. */
  onOpenPage: (pageId: string) => void;
};

/**
 * How the pane draws an entry: as the Feed draws the row, its preview and
 * receipt, a page's preview, or a site page's fixes as its search result.
 */
type PaneKind = "post" | "receipt" | "archived" | "page" | "fixes";

function paneKind(entry: ContentEntry): PaneKind {
  if (entry.kind === "fixes") return "fixes";
  if (entry.kind !== "item") return "page";
  if (entry.group === "archived") return "archived";
  return feedRowKind(entry.item) === "post" ? "post" : "receipt";
}

/**
 * One Library entry in the document pane. A ledger row is the Feed's own row
 * (`FeedPost` or `FeedReceipt`, chosen by `feedRowKind`) with the Feed's
 * shared actions, so a post here reads and acts exactly as it does there; a
 * receipt follows the full preview. A draft or an article page shows its
 * preview and opens its page. A page of the owner's site shows as a results
 * page lists it, Now and After, then each of its fixes as the Feed's row or
 * receipt. A row gone from the ledger says so.
 */
export function CmoItemPane(props: CmoItemPaneProps) {
  const timeZone = () => effectiveTimeZone();
  const now = () => props.data.now();
  const entry = createMemo(
    () => props.data.entries().find((candidate) => candidate.key === props.itemKey) ?? null,
  );
  const kind = createMemo(() => {
    const shown = entry();
    return shown ? paneKind(shown) : null;
  });
  const item = () => {
    const shown = entry();
    return shown?.kind === "item" ? shown.item : null;
  };
  const fixes = () => {
    const shown = entry();
    return shown?.kind === "fixes" ? shown.page : null;
  };
  const pageId = () => {
    const shown = entry();
    if (shown?.kind === "draft") return shown.draft.pageId;
    return shown?.kind === "article" ? shown.article.pageId : null;
  };
  const loading = () => props.data.state() === "loading" && entry() === null;
  /**
   * The line under where it stands: whose say-so a row goes out, or went
   * out, under (what still waits on the owner has none yet), or the page a
   * draft sits on.
   */
  const consent = () => {
    const shown = entry();
    if (!shown) return null;
    const options = { now: now(), timeZone: timeZone() };
    if (shown.kind === "fixes") return null;
    if (shown.kind !== "item")
      return metaLine(shown, { ...options, destinations: props.data.destinations() });
    return shown.group === "going" || shown.group === "shipped"
      ? consentLine(shown.item, options)
      : null;
  };
  /** The entry as it will show where it goes; one element, kept while the entry is. */
  const Preview = (shown: { entry: ContentEntry }) => (
    <CmoPreview
      entry={shown.entry}
      botId={props.botId}
      brand={props.data.feed()?.brand}
      now={now()}
      timeZone={timeZone()}
    />
  );

  return (
    <section
      class="spaces-page cmo-pane"
      aria-label="Library item"
      data-item-scope=""
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        // A dialog over the row (Take down) closes itself; an open editor keeps what was typed.
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("dialog, textarea, input, select")) return;
        event.preventDefault();
        event.stopPropagation();
        props.onBack();
      }}
    >
      <div class="spaces-page-bar">
        <button
          type="button"
          class="spaces-icon-btn spaces-back"
          aria-label="Back to library"
          onClick={() => props.onBack()}
        >
          <BackGlyph />
        </button>
        <nav class="spaces-crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <button type="button" onClick={() => props.onAll()}>
                All
              </button>
            </li>
            <Show when={props.spaceName}>
              {(name) => (
                <li>
                  <button type="button" onClick={() => props.onBack()}>
                    {name()}
                  </button>
                </li>
              )}
            </Show>
            <li>
              <button type="button" onClick={() => props.onBack()}>
                Library
              </button>
            </li>
            <Show when={entry()}>
              {(shown) => (
                <li>
                  <span aria-current="page">{shown().title}</span>
                </li>
              )}
            </Show>
          </ol>
        </nav>
        <button
          type="button"
          class="spaces-icon-btn spaces-expand"
          aria-label={props.expanded ? "Collapse document" : "Expand document"}
          aria-pressed={props.expanded}
          onClick={() => props.onExpand()}
        >
          <ExpandGlyph expanded={props.expanded} />
        </button>
      </div>
      <div class="spaces-page-scroll" aria-busy={loading() || undefined}>
        <Switch
          fallback={
            <div class="spaces-empty cmo-pane-gone">
              <p role="status">No longer here.</p>
              <button type="button" class="btn quiet" onClick={() => props.onBack()}>
                Back to library
              </button>
            </div>
          }
        >
          <Match when={loading()}>
            <LoadingState copy="Opening…" />
          </Match>
          <Match when={entry()}>
            {(shown) => (
              <div class="spaces-doc cmo-pane-doc">
                <h2 class="cmo-pane-title">{shown().title}</h2>
                <div class="cmo-pane-status">
                  <p class="spaces-status">
                    {CONTENT_GROUP_NAMES[shown().group]} · {CONTENT_CHANNEL_NAMES[shown().channel]}
                  </p>
                  <Show when={consent()}>
                    {(line) => <p class="spaces-status cmo-pane-consent">{line()}</p>}
                  </Show>
                </div>
                <div class="cmo-pane-body">
                  <Switch>
                    <Match when={kind() === "post" ? item() : null}>
                      {(row) => (
                        <ul class="cmo-feed-items">
                          <FeedPost
                            item={row()}
                            botId={props.botId}
                            brand={props.data.feed()?.brand}
                            destinations={props.data.destinations()}
                            timeZone={timeZone()}
                            now={now()}
                            actions={props.data.actions}
                            onOpenPage={props.onOpenPage}
                            discloseAi={props.data.autopilot()?.settings.discloseAi ?? false}
                          />
                        </ul>
                      )}
                    </Match>
                    <Match when={kind() === "receipt" ? item() : null}>
                      {(row) => (
                        <>
                          <Preview entry={shown()} />
                          <ul class="cmo-feed-receipts">
                            <FeedReceipt
                              item={row()}
                              now={now()}
                              timeZone={timeZone()}
                              destinations={props.data.destinations()}
                              actions={props.data.actions}
                            />
                          </ul>
                        </>
                      )}
                    </Match>
                    <Match when={kind() === "archived"}>
                      <Preview entry={shown()} />
                    </Match>
                    <Match when={kind() === "fixes" ? fixes() : null}>
                      {(page) => (
                        <FixResult
                          page={page()}
                          botId={props.botId}
                          brand={props.data.feed()?.brand}
                          destinations={props.data.destinations()}
                          now={now()}
                          timeZone={timeZone()}
                          actions={props.data.actions}
                        />
                      )}
                    </Match>
                    <Match when={kind() === "page" ? pageId() : null}>
                      {(id) => (
                        <>
                          <Preview entry={shown()} />
                          <button
                            type="button"
                            class={`${textButton} cmo-pane-open`}
                            onClick={() => props.onOpenPage(id())}
                          >
                            Open page
                          </button>
                        </>
                      )}
                    </Match>
                  </Switch>
                </div>
              </div>
            )}
          </Match>
        </Switch>
      </div>
    </section>
  );
}
