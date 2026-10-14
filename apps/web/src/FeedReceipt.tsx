import type { Destination, MarketingItem } from "@hush/contracts";
import { deliveryFailureLabel, splitXThread } from "@hush/contracts";
import { createEffect, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { destinationName } from "./lib/connections";
import { canTakeDown, clockLabel, consentWord, receiptBadge } from "./lib/feed";
import type { ItemActions } from "./lib/item-actions";
import { channelName, itemHref } from "./lib/item-urls";
import { createModalDialog } from "./lib/solid";
import { ChannelGlyph } from "./MarketingReview";

const CHECK_NAMES = { live: "Live", removed: "Removed", unknown: "Unknown" } as const;

export type FeedReceiptProps = {
  item: MarketingItem;
  now: Date;
  timeZone: string;
  /** Names for the item's destination; its id stands in while they load. */
  destinations: readonly Destination[];
  /**
   * What the row can do: Retry queues a failed "api" item again, and Take
   * down removes a shipped one; the owner's own rows have neither.
   */
  actions: ItemActions;
  hidden?: boolean | undefined;
  /** The Feed can reveal the exact stored copy without opening an external site. */
  reviewable?: boolean | undefined;
  onRetain?: ((retain: boolean) => void) | undefined;
};

/**
 * A receipt: what went out, when, who let it out, whether it is still up,
 * and what it did. An "api" item on its way says when it goes out while that
 * is ahead, and Sending… once it is due; once it failed, why in fixed words
 * and a way to try again. A thread whose head went out and a later post did
 * not says so. What the owner can take down offers it, behind a confirmation.
 */
export function FeedReceipt(props: FeedReceiptProps) {
  const [confirming, setConfirming] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  const id = createUniqueId();
  createEffect(() => props.onRetain?.(confirming() || expanded()));
  onCleanup(() => props.onRetain?.(false));
  const published = () =>
    props.item.publishedAt
      ? clockLabel(props.item.publishedAt, { timeZone: props.timeZone, now: props.now })
      : null;
  // A post the owner took down is gone, or a draft again: nothing to open.
  const href = () => (props.item.takenDownAt ? null : itemHref(props.item));
  const badge = () => receiptBadge(props.item, { now: props.now, timeZone: props.timeZone });
  const destination = () => destinationName(props.destinations, props.item.destinationId);
  const failed = () => props.item.path === "api" && props.item.status === "failed";
  const busy = () => props.actions.busy(props.item.id);
  /** "· autopilot" or "· you approved" after when it went out. */
  const consent = () => consentWord(props.item);
  const removable = () => canTakeDown(props.item, props.destinations);
  const latest = () => props.item.metrics.at(-1);
  const metrics = () => {
    const entry = latest();
    if (!entry) return null;
    const values = Object.entries(entry.values).map(([key, value]) => `${value} ${key}`);
    return [entry.source, ...values].join(" · ");
  };
  return (
    <li
      class="cmo-feed-receipt"
      data-item-id={props.item.id}
      aria-label={props.item.title}
      data-status={props.item.status}
      data-path={props.item.path}
      aria-busy={busy()}
      hidden={props.hidden}
    >
      <ChannelGlyph channel={props.item.channel} />
      <div class="cmo-feed-receipt-text">
        <p class="cmo-feed-receipt-title">
          <Show when={props.reviewable} fallback={props.item.title}>
            <button
              type="button"
              class="feed-receipt-title-button"
              aria-label={`View ${props.item.title}`}
              aria-expanded={expanded()}
              aria-controls={`${id}-body`}
              onClick={() => setExpanded((value) => !value)}
            >
              {props.item.title}
            </button>
          </Show>
          <Show when={badge()}>{(name) => <span class="marketing-badge">{name()}</span>}</Show>
        </p>
        <div class="cmo-feed-receipt-meta">
          <span>{channelName(props.item.channel)}</span>
          <Show when={destination()}>{(name) => <span>To {name()}</span>}</Show>
          <Show when={published()}>
            {(when) => (
              <span>
                <span>{when()}</span>
                <Show when={consent()}>
                  {(word) => <span class="cmo-feed-receipt-consent"> · {word()}</span>}
                </Show>
              </span>
            )}
          </Show>
          <Show when={failed() ? props.item.failure : undefined}>
            {(reason) => (
              <span class="cmo-feed-receipt-failure">{deliveryFailureLabel(reason())}</span>
            )}
          </Show>
          <Show when={props.item.checks.length > 0}>
            <ol class="cmo-feed-checks" aria-label="Liveness checks">
              <For each={props.item.checks}>
                {(check) => (
                  <li
                    class="cmo-feed-check"
                    data-state={check.state}
                    title={`${CHECK_NAMES[check.state]} · ${clockLabel(check.at, {
                      timeZone: props.timeZone,
                      now: props.now,
                    })}`}
                  >
                    <span class="sr-only">{CHECK_NAMES[check.state]}</span>
                  </li>
                )}
              </For>
            </ol>
          </Show>
          <Show when={metrics()}>{(line) => <span>{line()}</span>}</Show>
        </div>
        <Show when={props.reviewable && expanded()}>
          <div id={`${id}-body`} class="feed-receipt-body">
            <span class="feed-receipt-version">Version {props.item.version}</span>
            <p>{props.item.body}</p>
          </div>
        </Show>
        <Show when={props.actions.failure(props.item.id)}>
          {(text) => (
            <p class="cmo-feed-item-error" role="alert">
              {text()}
            </p>
          )}
        </Show>
      </div>
      <Show when={failed()}>
        <button
          type="button"
          class="btn quiet cmo-feed-open"
          disabled={busy()}
          onClick={() => void props.actions.retry(props.item)}
        >
          Retry
        </button>
      </Show>
      <Show when={removable()}>
        <button
          type="button"
          class="btn quiet cmo-feed-open"
          disabled={busy()}
          aria-haspopup="dialog"
          onClick={() => setConfirming(true)}
        >
          Take down
        </button>
      </Show>
      <Show when={href()}>
        {(value) => (
          <a class="btn quiet cmo-feed-open" href={value()} target="_blank" rel="noreferrer">
            Open
          </a>
        )}
      </Show>
      <Show when={confirming()}>
        <TakeDownDialog
          item={props.item}
          blog={destination()}
          onConfirm={() => {
            setConfirming(false);
            void props.actions.takeDown(props.item);
          }}
          onCancel={() => setConfirming(false)}
        />
      </Show>
    </li>
  );
}

type TakeDownDialogProps = {
  item: MarketingItem;
  /** The article's blog, by name. */
  blog: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** What Take down does, said before it does it: a post can't come back, an article goes to draft. */
function TakeDownDialog(props: TakeDownDialogProps) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let cancel: HTMLButtonElement | undefined;
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => props.onCancel(),
    // The safe choice takes focus: Enter never deletes by accident.
    initialFocus: () => cancel,
  });
  const x = () => props.item.channel === "x";
  const title = () => {
    if (!x()) return "Unpublish this article?";
    return splitXThread(props.item.body).length > 1
      ? "Delete this thread from X?"
      : "Delete this post from X?";
  };
  const body = () =>
    x() ? "It can’t be restored." : `It goes back to draft on ${props.blog ?? "your blog"}.`;
  return (
    <dialog
      ref={dialog}
      class="cmo-feed-confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
    >
      <h2 id={`${id}-title`}>{title()}</h2>
      <p id={`${id}-body`}>{body()}</p>
      <div class="cmo-feed-confirm-actions">
        <button type="button" class="btn cmo-feed-danger" onClick={() => props.onConfirm()}>
          {x() ? "Delete" : "Unpublish"}
        </button>
        <button ref={cancel} type="button" class="btn quiet" onClick={() => props.onCancel()}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}
