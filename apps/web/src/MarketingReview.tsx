import type {
  Bot,
  ConnectionProvider,
  Destination,
  MarketingBlock,
  MarketingItemChannel,
} from "@hush/contracts";
import type { Accessor, JSX } from "solid-js";
import {
  batch,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js";
import { ExpandGlyph } from "./expand-glyph";
import { rpc } from "./lib/rpc";
import { createEventListener, createModalDialog } from "./lib/solid";
import type { MarketingIdentity } from "./MarketingCard";

/**
 * A document opens as a Spaces page does, beside a narrower chat or over the
 * whole stage; a panel keeps a sidebar beside the chat.
 */
export type MarketingReviewSize = "document" | "panel";

export type MarketingReviewEntry = {
  id: string;
  /** What the pane holds, over its title: "Review" when left out. Its close button follows it. */
  eyebrow?: string;
  closeLabel?: string;
  /** Read as the pane renders, so a getter keeps the heading live. */
  title: string;
  content: () => JSX.Element;
  trigger: HTMLElement;
  /** "document" when left out. */
  size?: MarketingReviewSize;
  /**
   * It opens on its own, not at the owner's hand: only as the pane beside a
   * visible chat with nothing else open there, once per id in a conversation,
   * and without moving focus. Closing it is the owner's to do.
   */
  auto?: boolean;
};

/** A document waiting on the owner, offered to the tray on the composer. */
export type MarketingTrayItem = {
  id: string;
  type: MarketingBlock["card"]["type"];
  title: string;
  version: number;
  status: "review" | "sending" | "retry";
  /** Arrived live, not loaded with the conversation. */
  entering: boolean;
  open: (trigger: HTMLElement) => void;
  retry: () => void;
  /** The document's own decision, when it needs no choices made in the pane. */
  accept?: { label: string; disabled: boolean; run: () => void };
};

export type MarketingReviewContextValue = {
  activeId: Accessor<string | undefined>;
  open: (entry: MarketingReviewEntry) => void;
  close: (id?: string) => void;
  /** Retain signal state only. Effects and DOM belong to the mounted review. */
  retain: <T>(id: string, create: () => T) => T;
  /**
   * A mounted document offers what the tray shows for it, undefined while it
   * needs nothing. The thread mounts every message, so its cards are the
   * registry; a windowed thread would have to offer from the messages instead.
   */
  offer: (id: string, item: Accessor<MarketingTrayItem | undefined>) => void;
  /** Withdraws this offer only: a remounted card may have offered again under the same id. */
  withdraw: (id: string, item: Accessor<MarketingTrayItem | undefined>) => void;
  /**
   * How a mounted card opens its document, by the card's block id, whatever
   * its state (waiting, answered or passed): undefined only while no card for
   * it is mounted.
   */
  opener: (blockId: string) => MarketingTrayItem["open"] | undefined;
  /** A mounted card registers how it opens its document; the returned call removes it. */
  registerOpener: (blockId: string, open: MarketingTrayItem["open"]) => () => void;
  /** Offers in conversation order, newest last, without dismissed ones. */
  tray: Accessor<readonly MarketingTrayItem[]>;
  /** "Not now" for one bar, until its document's status changes. */
  dismiss: (id: string) => void;
  /** The bot's name, for copy that speaks of it; undefined where the host gave none. */
  botName: Accessor<string | undefined>;
  /**
   * Where this conversation's bot can publish: its connected destinations,
   * read once a publish card asks for them. Null until a read lands (or while
   * none does), so a card tells "not known yet" from "none connected".
   */
  destinations: Accessor<readonly Destination[] | null>;
  /** The conversation's bot (the provider's scope): the site icon route is asked under it. */
  botId: Accessor<string>;
  /** Who the conversation's posts come from, as far as it says (`marketingIdentity`). */
  identity: Accessor<MarketingIdentity>;
  /**
   * The CMO the conversation works for (the bot itself, or a task's parent):
   * its Feed names the brand a conversation without one previews as.
   */
  cmoId: Accessor<string | undefined>;
  /** Contextual provider setup, returned to the same task after authorization. */
  connectionSetup: Accessor<{ bot: Bot; providers: readonly ConnectionProvider[] } | undefined>;
  /** Starts inspection only at the owner's explicit request. */
  requestSeo?: ((botId: string, clientNonce: string) => Promise<void>) | undefined;
  /** Reconcile sidebar counts after work creates or changes a schedule. */
  refreshWorkCounts?: ((botId: string) => void) | undefined;
  /** Opens the saved source of a generated artifact in the existing Spaces editor. */
  openPage?: ((spaceId: string, pageId: string) => void) | undefined;
};

const MarketingReviewContext = createContext<MarketingReviewContextValue>();

/**
 * The layout width from which a pane sits beside the chat rather than over it:
 * a document needs both of Spaces' columns (320px and 440px) with room to
 * spare, a panel today's sidebar.
 */
const SPLIT_AT = {
  document: 780,
  panel: 780,
} as const satisfies Record<MarketingReviewSize, number>;

const sizeOf = (entry: MarketingReviewEntry): MarketingReviewSize => entry.size ?? "document";

export function useMarketingReview(): MarketingReviewContextValue | undefined {
  return useContext(MarketingReviewContext);
}

type MarketingReviewProviderProps = {
  /** The conversation's bot: its id scopes working state and names its destinations. */
  scope: string;
  botName?: string;
  /** The conversation's brief product and site, for the previews' author (`marketingIdentity`). */
  identity?: MarketingIdentity;
  /** The CMO the conversation works for, whose brand fills what the conversation lacks. */
  cmo?: string | undefined;
  connectionSetup?: { bot: Bot; providers: readonly ConnectionProvider[] } | undefined;
  onRequestSeo?: ((botId: string, clientNonce: string) => Promise<void>) | undefined;
  onRefreshWorkCounts?: ((botId: string) => void) | undefined;
  onOpenPage?: ((spaceId: string, pageId: string) => void) | undefined;
  active?: boolean;
  children: JSX.Element;
  onOpen?: () => void;
};

const NO_IDENTITY: MarketingIdentity = {};
const sameIdentity = (a: MarketingIdentity, b: MarketingIdentity) =>
  a.product === b.product &&
  a.pitch === b.pitch &&
  a.siteUrl === b.siteUrl &&
  a.setupIntent === b.setupIntent;

/** One document pane, with transient working edits kept only for the current conversation. */
export function MarketingReviewProvider(props: MarketingReviewProviderProps) {
  let layout!: HTMLDivElement;
  const [active, setActive] = createSignal<MarketingReviewEntry>();
  /** The layout's own width, as last measured. */
  const [width, setWidth] = createSignal(0);
  const fits = (entry: MarketingReviewEntry, at: number) => at >= SPLIT_AT[sizeOf(entry)];
  // An automatic workflow leaves more room for the conversation. Manually opened
  // panels can use the narrower split without surprising the owner while typing.
  const fitsAutomatic = (entry: MarketingReviewEntry, at: number) =>
    fits(entry, at) && (sizeOf(entry) !== "panel" || at >= 900);
  const split = createMemo(() => {
    const entry = active();
    return entry !== undefined && fits(entry, width());
  });
  /**
   * The document the owner expanded over the whole stage. Held by the entry
   * itself, so it ends when the pane closes or another entry opens.
   */
  const [expandedEntry, setExpandedEntry] = createSignal<MarketingReviewEntry>();
  const expanded = createMemo(() => split() && expandedEntry() === active());
  const activeSize = () => {
    const entry = active();
    return entry && sizeOf(entry);
  };
  const toggleExpanded = () => {
    const entry = untrack(active);
    if (!entry || sizeOf(entry) !== "document") return;
    setExpandedEntry(untrack(expandedEntry) === entry ? undefined : entry);
  };
  const retained = new Map<string, unknown>();
  /** Every mounted card's document opener, by block id: answered and passed ones too. */
  const [openers, setOpeners] = createSignal<ReadonlyMap<string, MarketingTrayItem["open"]>>(
    new Map(),
  );
  const [offers, setOffers] = createSignal<
    readonly { id: string; item: Accessor<MarketingTrayItem | undefined> }[]
  >([]);
  const [dismissed, setDismissed] = createSignal<ReadonlyMap<string, string>>(new Map());
  /** Entries that tried to open on their own, by conversation: none tries twice. */
  const autoOpened = new Map<string, Set<string>>();
  /** The conversation the open review belongs to; focus never follows it into another. */
  let openedIn: string | undefined;
  const [destinations, setDestinations] = createSignal<readonly Destination[] | null>(null);
  /**
   * The bot whose destinations were asked for; cleared when a pane opens, so
   * a site connected since is offered on the next card without a new
   * conversation. The last list stands in while the read is on its way.
   */
  let destinationsFor: string | undefined;
  const readDestinations = () => {
    const scope = untrack(() => props.scope);
    if (destinationsFor === scope) return;
    destinationsFor = scope;
    rpc.connections
      .list({ botId: scope })
      .then((listing) => {
        if (destinationsFor === scope) setDestinations(listing.destinations);
      })
      .catch(() => {});
  };
  const tray = createMemo(() =>
    offers()
      .flatMap(({ id, item }) => {
        const current = item();
        return current && dismissed().get(id) !== current.status ? [current] : [];
      })
      .slice(-TRAY_LIMIT),
  );

  // Read from the whole conversation as it streams; documents follow only a real change.
  const identity = createMemo(() => props.identity ?? NO_IDENTITY, NO_IDENTITY, {
    equals: sameIdentity,
  });

  const close = (id?: string) => {
    const previous = active();
    if (!previous || (id !== undefined && previous.id !== id)) return;
    const scope = openedIn;
    setActive(undefined);
    // A compact dialog must leave the top layer before focus can return outside it.
    queueMicrotask(() => {
      if (active() || props.active === false || props.scope !== scope) return;
      // A tray bar that left once its document was sent hands focus to the field.
      const target = previous.trigger.isConnected
        ? previous.trigger
        : layout.querySelector<HTMLElement>(".message-composer-input");
      target?.focus({ preventScroll: true });
    });
  };
  const context: MarketingReviewContextValue = {
    activeId: createMemo(() => active()?.id),
    open(entry) {
      if (entry.auto) {
        const scope = untrack(() => props.scope);
        const tried = autoOpened.get(scope) ?? new Set<string>();
        autoOpened.set(scope, tried);
        if (tried.has(entry.id)) return;
        tried.add(entry.id);
        // Beside a chat the owner is looking at, never as a modal over it, and
        // never in place of what they opened: the computer stays, and so does
        // a review.
        if (props.active === false || !fitsAutomatic(entry, untrack(width)) || untrack(active))
          return;
      } else {
        props.onOpen?.();
        if (props.active === false) return;
      }
      openedIn = props.scope;
      // A pane reads the destinations afresh: the owner may have connected one since.
      destinationsFor = undefined;
      batch(() => {
        setExpandedEntry(undefined);
        setActive(entry);
      });
    },
    close,
    retain<T>(id: string, create: () => T): T {
      if (!retained.has(id)) retained.set(id, untrack(create));
      return retained.get(id) as T;
    },
    offer(id, item) {
      setOffers((list) => [...list.filter((offer) => offer.id !== id), { id, item }]);
    },
    withdraw(id, item) {
      setOffers((list) => list.filter((offer) => offer.id !== id || offer.item !== item));
    },
    opener(blockId) {
      const registered = openers().get(blockId);
      if (registered) return registered;
      // A card offers under `${blockId}:${version}`.
      const offered = offers().findLast(
        ({ id, item }) => id.slice(0, id.lastIndexOf(":")) === blockId && item() !== undefined,
      );
      return offered?.item()?.open;
    },
    registerOpener(blockId, open) {
      setOpeners((map) => new Map(map).set(blockId, open));
      return () =>
        setOpeners((map) => {
          // A remounted card may have registered again: remove only this one.
          if (map.get(blockId) !== open) return map;
          const next = new Map(map);
          next.delete(blockId);
          return next;
        });
    },
    tray,
    dismiss(id) {
      const current = untrack(tray).find((item) => item.id === id);
      if (current) setDismissed((map) => new Map(map).set(id, current.status));
    },
    botName: () => props.botName,
    destinations() {
      readDestinations();
      return destinations();
    },
    botId: () => props.scope,
    identity,
    cmoId: () => props.cmo,
    connectionSetup: () => props.connectionSetup,
    requestSeo: props.onRequestSeo,
    refreshWorkCounts: props.onRefreshWorkCounts,
    openPage: props.onOpenPage,
  };

  // A dismissal lasts while its status does: a bar that fails again comes back.
  createEffect(() => {
    const map = dismissed();
    if (map.size === 0) return;
    const current = new Map(offers().map(({ id, item }) => [id, item()?.status]));
    const kept = [...map].filter(([id, status]) => current.get(id) === status);
    if (kept.length < map.size) setDismissed(new Map(kept));
  });

  createEffect(
    on(
      () => props.scope,
      () => {
        // Switching conversations must not move focus back into the previous bot.
        // Offers stay: the new bot's cards have offered already, the old ones withdrew.
        setActive(undefined);
        retained.clear();
        setDismissed(new Map());
        destinationsFor = undefined;
        setDestinations(null);
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    // A hidden chat must not leave a dialog in the top layer or steal focus.
    if (props.active === false) setActive(undefined);
  });
  onCleanup(() => retained.clear());
  /**
   * A pane that opened on its own belongs beside the chat: when the layout
   * narrows under it while the owner works elsewhere, it goes quietly rather
   * than turning into a modal over their work. Once they are in it, it stays.
   */
  const applyWidth = (next: number) =>
    batch(() => {
      const entry = untrack(active);
      const pane = layout.querySelector(".marketing-review-pane");
      if (entry?.auto && !fitsAutomatic(entry, next) && !pane?.contains(document.activeElement))
        setActive(undefined);
      setWidth(next);
    });
  onMount(() => {
    const measure = () => applyWidth(layout.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") {
      createEventListener(window, "resize", measure);
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((candidate) => candidate.target === layout);
      if (entry) applyWidth(entry.contentRect.width);
    });
    observer.observe(layout);
    onCleanup(() => observer.disconnect());
  });

  return (
    <MarketingReviewContext.Provider value={context}>
      <div
        class="marketing-review-layout"
        data-size={activeSize()}
        data-split={split() || undefined}
        data-expanded={expanded() || undefined}
        ref={layout}
      >
        {/* Under an expanded document the chat is out of reach, not gone: it keeps its place. */}
        <div class="marketing-chat-column" bool:inert={expanded()}>
          {props.children}
        </div>
        <Show when={active()} keyed>
          {(entry) => (
            <Show
              when={split()}
              fallback={<CompactReview entry={entry} onClose={() => close(entry.id)} />}
            >
              <DesktopReview
                entry={entry}
                onClose={() => close(entry.id)}
                expanded={expanded()}
                onExpand={toggleExpanded}
              />
            </Show>
          )}
        </Show>
      </div>
    </MarketingReviewContext.Provider>
  );
}

/** Few enough to read at a glance; older ones stay open from their rows. */
const TRAY_LIMIT = 3;

/** How the tray tells a document's state; the document's own status line says the same while it waits. */
export const TRAY_STATUS = {
  review: "Waiting for you",
  sending: "Sending…",
  retry: "Not sent",
} as const satisfies Record<MarketingTrayItem["status"], string>;

/** Documents waiting on the owner, riding on the composer's field. */
export function MarketingTray() {
  const review = useMarketingReview();
  let root: HTMLElement | undefined;
  const ids = createMemo(() => review?.tray().map((item) => item.id) ?? [], [], {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  /**
   * Runs an action that may take the pressed control, or the whole tray, away:
   * focus stays on a bar while one is left, or returns to the field.
   */
  const keepFocus = (pressed: HTMLElement, action: () => void) => {
    // The tray leaves with its last bar, so find the dock first.
    const dock = root?.closest(".chat-compose-dock");
    action();
    queueMicrotask(() => {
      if (pressed.isConnected) return;
      const next =
        dock?.querySelector<HTMLElement>(".marketing-tray-open") ??
        dock?.querySelector<HTMLElement>(".message-composer-input");
      next?.focus({ preventScroll: true });
    });
  };
  // Bars leave on their own too (a response sent, a newer message): focus held
  // in the tray then moves on rather than falling to the page.
  let dock: Element | null | undefined;
  let holdsFocus = false;
  createEffect(
    on(
      ids,
      () =>
        queueMicrotask(() => {
          const focused = document.activeElement;
          if (!holdsFocus || (focused && focused !== document.body)) return;
          holdsFocus = false;
          const next =
            dock?.querySelector<HTMLElement>(".marketing-tray-open") ??
            dock?.querySelector<HTMLElement>(".message-composer-input");
          next?.focus({ preventScroll: true });
        }),
      { defer: true },
    ),
  );
  // Sending and failures are announced; the bars themselves stay quiet.
  const announcement = () =>
    (review?.tray() ?? [])
      .filter((item) => item.status !== "review")
      .map((item) => `${item.title} v${item.version}, ${TRAY_STATUS[item.status]}`)
      .join(". ");
  return (
    <>
      <span class="sr-only" role="status">
        {announcement()}
      </span>
      <Show when={review && ids().length > 0}>
        <section
          ref={root}
          class="marketing-tray"
          aria-label="Waiting for you"
          onFocusIn={() => {
            holdsFocus = true;
            dock = root?.closest(".chat-compose-dock");
          }}
          onFocusOut={(event) => {
            // Focus moved somewhere real; a removed control reports no target.
            const next = event.relatedTarget;
            if (next instanceof Node && !root?.contains(next)) holdsFocus = false;
          }}
        >
          <For each={ids()}>
            {(id) => {
              const item = () => review?.tray().find((candidate) => candidate.id === id);
              return (
                <Show when={item()}>
                  {(bar) => (
                    <div
                      class="marketing-tray-item"
                      data-state={bar().status}
                      data-entering={bar().entering || undefined}
                    >
                      <button
                        type="button"
                        class="marketing-tray-open"
                        aria-label={`${bar().title} v${bar().version}, ${TRAY_STATUS[bar().status]}${bar().status === "review" ? ", Review" : ""}`}
                        aria-expanded={review?.activeId() === id}
                        onClick={(event) => bar().open(event.currentTarget)}
                      >
                        <MarketingGlyph type={bar().type} />
                        <span class="marketing-tray-title">{bar().title}</span>
                        <span class="marketing-tray-version">v{bar().version}</span>
                        <span class="marketing-tray-status">{TRAY_STATUS[bar().status]}</span>
                        <Show when={bar().status === "review"}>
                          <span class="marketing-tray-cta" aria-hidden="true">
                            Review
                          </span>
                        </Show>
                      </button>
                      <Show when={bar().status === "review" ? bar().accept : undefined}>
                        {(accept) => (
                          <button
                            type="button"
                            class="marketing-tray-accept"
                            disabled={accept().disabled}
                            onClick={(event) =>
                              keepFocus(event.currentTarget, () => accept().run())
                            }
                          >
                            {accept().label}
                          </button>
                        )}
                      </Show>
                      <Show when={bar().status === "retry"}>
                        <button
                          type="button"
                          class="text-btn marketing-tray-retry"
                          onClick={(event) => keepFocus(event.currentTarget, () => bar().retry())}
                        >
                          Retry
                        </button>
                      </Show>
                      <Show when={bar().status !== "sending"}>
                        <button
                          type="button"
                          class="icon-btn marketing-tray-dismiss"
                          aria-label={`Dismiss ${bar().title}`}
                          onClick={(event) =>
                            keepFocus(event.currentTarget, () => review?.dismiss(id))
                          }
                        >
                          <svg viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m6 6 8 8M14 6l-8 8" />
                          </svg>
                        </button>
                      </Show>
                    </div>
                  )}
                </Show>
              );
            }}
          </For>
        </section>
      </Show>
    </>
  );
}

/** A document, a checklist for a plan, a chart for results, a send for publish, a wrench for fixes. */
export function MarketingGlyph(props: { type: MarketingBlock["card"]["type"] }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <Switch
        fallback={
          <>
            <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
            <path d="M14 3v5h5M9 12h6M9 16h6" />
          </>
        }
      >
        <Match when={props.type === "results"}>
          <path d="M4 4v16h16M8 16v-4M12 16V8M16 16V5" />
        </Match>
        <Match when={props.type === "plan"}>
          <path d="M11 6h9M11 12h9M11 18h9M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17" />
        </Match>
        <Match when={props.type === "publish"}>
          <path d="m4 12 16-8-5 16-3-6-8-2Zm8 2 8-10" />
        </Match>
        <Match when={props.type === "fixes"}>
          <path d="M14.5 4.5a4 4 0 0 0-4.8 5.3L4 15.5 8.5 20l5.7-5.7a4 4 0 0 0 5.3-4.8l-2.6 2.6-2.7-.7-.7-2.7 2.5-2.5Z" />
        </Match>
      </Switch>
    </svg>
  );
}

/**
 * A channel's mark: a letter tile for the social ones, a line glyph for the
 * owner's own site, repo, video and mail. Decorative; the channel's name sits
 * beside it.
 */
export function ChannelGlyph(props: { channel: MarketingItemChannel }) {
  const letters = () => CHANNEL_LETTERS[props.channel];
  return (
    <span class="channel-glyph" data-channel={props.channel} aria-hidden="true">
      <Show
        when={letters()}
        fallback={
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <Switch>
              <Match when={props.channel === "site" || props.channel === "cms"}>
                <circle cx="12" cy="12" r="8" />
                <path d="M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16" />
              </Match>
              <Match when={props.channel === "repo"}>
                <path d="M7 4v16M7 8c0 4 10 2 10 6v2M17 4v2" />
                <circle cx="7" cy="20" r="1" />
                <circle cx="17" cy="18" r="1" />
              </Match>
              <Match when={props.channel === "video"}>
                <rect x="3" y="6" width="18" height="12" rx="2" />
                <path d="m10 9 5 3-5 3V9Z" />
              </Match>
              <Match when={props.channel === "mail"}>
                <rect x="3" y="5" width="18" height="14" rx="3" />
                <path d="m3 6 9 7 9-7" />
              </Match>
            </Switch>
          </svg>
        }
      >
        {(text) => <span>{text()}</span>}
      </Show>
    </span>
  );
}

const CHANNEL_LETTERS: Partial<Record<MarketingItemChannel, string>> = {
  x: "X",
  linkedin: "in",
  reddit: "r/",
  hacker_news: "Y",
};

type ReviewPaneProps = { entry: MarketingReviewEntry; onClose: () => void };

function DesktopReview(props: ReviewPaneProps & { expanded: boolean; onExpand: () => void }) {
  const titleId = createUniqueId();
  let closeButton: HTMLButtonElement | undefined;
  // A pane that opened on its own leaves focus where the owner is working.
  onMount(() => {
    if (!props.entry.auto) closeButton?.focus({ preventScroll: true });
  });
  return (
    <aside
      class="marketing-review-pane"
      data-size={sizeOf(props.entry)}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          document.querySelector("dialog[open]")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <ReviewContents
        entry={props.entry}
        onClose={props.onClose}
        titleId={titleId}
        closeRef={(node) => {
          closeButton = node;
        }}
        expanded={props.expanded}
        onExpand={() => props.onExpand()}
      />
    </aside>
  );
}

function CompactReview(props: ReviewPaneProps) {
  const titleId = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  let closeButton: HTMLButtonElement | undefined;
  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: () => props.onClose(),
    initialFocus: () => closeButton,
    restoreFocus: false,
  });
  return (
    <dialog
      class="marketing-review-pane marketing-review-dialog"
      data-size={sizeOf(props.entry)}
      ref={dialog}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <ReviewContents
        {...props}
        titleId={titleId}
        closeRef={(node) => {
          closeButton = node;
        }}
      />
    </dialog>
  );
}

function ReviewContents(
  props: ReviewPaneProps & {
    titleId: string;
    closeRef: (node: HTMLButtonElement) => void;
    /** Beside the chat, a document can take the whole stage; a dialog has no such choice. */
    expanded?: boolean;
    onExpand?: () => void;
  },
) {
  const eyebrow = () => props.entry.eyebrow ?? "Review";
  const close = (look: "icon-btn" | "spaces-icon-btn") => (
    <button
      type="button"
      class={`${look} marketing-review-close`}
      aria-label={props.entry.closeLabel ?? `Close ${eyebrow().toLowerCase()}`}
      ref={props.closeRef}
      onClick={() => props.onClose()}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="m5 5 10 10M15 5 5 15" />
      </svg>
    </button>
  );
  return (
    <Show
      when={sizeOf(props.entry) === "document"}
      fallback={
        <>
          <header class="marketing-review-header">
            <div>
              <span class="marketing-review-eyebrow">{eyebrow()}</span>
              <h2 id={props.titleId}>{props.entry.title}</h2>
            </div>
            {close("icon-btn")}
          </header>
          <div class="marketing-review-body">{props.entry.content()}</div>
        </>
      }
    >
      {/* As a Spaces page: a slim bar over the document, both in one reading column. */}
      <div class="marketing-review-body">
        <div class="marketing-review-bar">
          <div class="marketing-review-crumbs">
            <span class="marketing-review-eyebrow">{eyebrow()}</span>
            <span class="marketing-review-crumb-rule" aria-hidden="true">
              /
            </span>
            <h2 id={props.titleId}>{props.entry.title}</h2>
          </div>
          <Show when={props.onExpand}>
            {(toggle) => (
              <button
                type="button"
                class="spaces-icon-btn marketing-review-expand"
                aria-label={props.expanded ? "Collapse document" : "Expand document"}
                aria-pressed={props.expanded === true}
                onClick={() => toggle()()}
              >
                <ExpandGlyph expanded={props.expanded === true} />
              </button>
            )}
          </Show>
          {close("spaces-icon-btn")}
        </div>
        {props.entry.content()}
      </div>
    </Show>
  );
}
