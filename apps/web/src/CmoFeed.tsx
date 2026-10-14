import type {
  Bot,
  ConnectionProvider,
  Destination,
  MarketingItem,
  MarketingItemChannel,
  StandingGrant,
} from "@hush/contracts";
import { isCardGrantScope, MARKETING_FEED_SHIPPED_MAX } from "@hush/contracts";
import type { Accessor } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { AutopilotCard } from "./AutopilotCard";
import { FeedPost } from "./FeedPost";
import { FeedReceipt } from "./FeedReceipt";
import { autopilotState } from "./lib/autopilot";
import { destinationName, grantActive, grantScopeName } from "./lib/connections";
import { clockLabel, feedRowKind, goingOutOf, needsYouOf, shippedOf } from "./lib/feed";
import type { ItemActions } from "./lib/item-actions";
import { channelName } from "./lib/item-urls";
import { createLedgerFeed } from "./lib/ledger-feed";
import type { NotifyPermission } from "./lib/notify";
import {
  noteNeedsYou,
  notifyEnabled,
  notifyPermission,
  requestNotifyPermission,
  setNotifyEnabled,
} from "./lib/notify";
import { rpc } from "./lib/rpc";
import { effectiveTimeZone } from "./lib/time-zone";
import { ToggleSwitch } from "./ScheduleView";
import { SearchGlyph } from "./SpacesParts";

type CmoFeedProps = {
  /** The root CMO; a task session shows its parent's feed. */
  bot: Bot;
  /** Opens a Space page an article proposal comes from. */
  onOpenPage?: ((pageId: string) => void) | undefined;
  /** Bumped when a run of the CMO, or of one of its task sessions, completed. */
  epoch?: number | undefined;
  /** Without a model nothing new is written: the Autopilot card says queued posts still go out. */
  modelConnected?: boolean | undefined;
  /** Opens Connections, for the Autopilot card's Connect and Reconnect. */
  onOpenConnections?: ((provider?: ConnectionProvider) => void) | undefined;
  controlsRequest?: number | undefined;
  onControlsShown?: (() => void) | undefined;
  /** Opens the bot's computer, where a run stopped at a human check. */
  onOpenComputer?: (() => void) | undefined;
  /** The existing See plans action, for runs a plan's end paused. */
  onOpenPlans?: (() => void) | undefined;
  /** Opens an item's composer on the bot's screen, where the workspace has a computer. */
  onOpenPost?: ((item: MarketingItem) => Promise<void>) | undefined;
};

/**
 * The CMO's work ledger: the autopilot it runs under, what needs the owner
 * (proposals one tap sends, copy to post by hand), what is going out (an
 * autopilot post as it will look, with Stop), what shipped (receipts,
 * liveness, Take down), the standing grants in force, and today's runs.
 * Reading and the owner's own receipts cost no compute, so nothing is gated.
 */
const FEED_PAGE_SIZE = 12;
const FEED_VIEWS = ["needs", "going", "history"] as const;
type FeedView = (typeof FEED_VIEWS)[number];
const VIEW_NAMES: Record<FeedView, string> = {
  needs: "Needs you",
  going: "Going out",
  history: "History",
};

export function CmoFeed(props: CmoFeedProps) {
  const headingId = createUniqueId();
  const ledger = createLedgerFeed(() => props.bot.id, { epoch: () => props.epoch ?? 0 });
  const { feed, grants, destinations, now, actions } = ledger;
  const [view, setView] = createSignal<FeedView>("needs");
  const [query, setQuery] = createSignal("");
  const [channel, setChannel] = createSignal<MarketingItemChannel | "all">("all");
  const [status, setStatus] = createSignal("all");
  const [limit, setLimit] = createSignal(FEED_PAGE_SIZE);
  const [controls, setControls] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  createEffect(
    on(
      () => props.controlsRequest,
      (request) => {
        if (request) {
          queueMicrotask(() => {
            if (disposed || !queueHeading?.isConnected) return;
            setControls(true);
            props.onControlsShown?.();
          });
        }
      },
    ),
  );
  const [retained, setRetained] = createSignal<ReadonlySet<string>>(new Set());
  let queueHeading: HTMLHeadingElement | undefined;
  const timeZone = () => effectiveTimeZone();
  const needsYou = () => (feed() ? needsYouOf(feed()!) : []);
  const goingOut = () => (feed() ? goingOutOf(feed()!) : []);
  const shipped = () => (feed() ? shippedOf(feed()!) : []);
  const itemsIn = (name: FeedView) =>
    name === "needs" ? needsYou() : name === "going" ? goingOut() : shipped();
  const all = createMemo(
    () => new Map([...needsYou(), ...goingOut(), ...shipped()].map((item) => [item.id, item])),
  );
  const channels = createMemo(() => {
    const names = new Set([...all().values()].map((item) => item.channel));
    const selected = channel();
    // Keep the visible choice honest if an action removes that channel's last item.
    if (selected !== "all") names.add(selected);
    return [...names];
  });
  const filtered = createMemo(() => {
    const text = query().trim().toLocaleLowerCase();
    return itemsIn(view()).filter(
      (item) =>
        (channel() === "all" || item.channel === channel()) &&
        (view() !== "history" || status() === "all" || item.status === status()) &&
        (!text ||
          [item.title, item.body, item.community, channelName(item.channel)].some((part) =>
            part?.toLocaleLowerCase().includes(text),
          )),
    );
  });
  const visible = createMemo(
    () =>
      new Set(
        filtered()
          .slice(0, limit())
          .map((item) => item.id),
      ),
  );
  // Only the first page and open reviews mount. Hidden reviews keep unfinished copy and links
  // through filters, without rendering the whole ledger's network previews up front.
  const rendered = createMemo(() =>
    [...all().keys()].filter((id) => visible().has(id) || retained().has(id) || actions.busy(id)),
  );
  const retain = (id: string, keep: boolean) =>
    setRetained((current) => {
      if (current.has(id) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(id);
      else next.delete(id);
      return next;
    });
  createEffect(
    on(
      () => props.bot.id,
      () => {
        setView("needs");
        setQuery("");
        setChannel("all");
        setStatus("all");
        setLimit(FEED_PAGE_SIZE);
        setControls(false);
        setRetained(new Set<string>());
      },
    ),
  );
  createEffect(on([view, query, channel, status], () => setLimit(FEED_PAGE_SIZE)));
  createEffect(() => {
    if (feed()) noteNeedsYou(props.bot.id, needsYou().length);
  });
  const activeGrants = () =>
    grants().filter((grant) => grant.revokedAt === null && isCardGrantScope(grant.scope));
  const discloseAi = () => ledger.autopilot()?.settings.discloseAi ?? false;
  const editFree = () => {
    const rate = feed()?.editFreeRate;
    return rate === null || rate === undefined ? "—" : `${Math.round(rate * 100)}%`;
  };
  const autopilotLabel = () => {
    const current = ledger.autopilot();
    if (!current || current.rows.length === 0) return null;
    if (current.settings.workPausedAt !== undefined) return "All work paused";
    if (current.settings.pausedAt !== undefined) return "Autopilot paused";
    if (
      current.blocked.length > 0 ||
      current.rows.some(
        (row) => row.state === "paused" || row.state === "reconnect" || row.state === "ended",
      )
    )
      return "Autopilot needs attention";
    if (props.modelConnected === false) return "Model disconnected";
    return `Autopilot ${autopilotState(current)?.toLowerCase() ?? "off"}`;
  };
  const attention = () => {
    const label = autopilotLabel();
    return label !== null && label !== "Autopilot on" && label !== "Autopilot off";
  };
  // An action may move the row into another view. Keep keyboard focus in the visible queue,
  // never inside a hidden retained review. The shared actions still own exact-version writes.
  const settle = async (run: () => Promise<boolean>) => {
    const before = document.activeElement;
    const fromRow = before instanceof HTMLElement && before.closest("[data-item-id]");
    const result = await run();
    const active = document.activeElement;
    if (
      fromRow &&
      (!active ||
        active === document.body ||
        (active instanceof HTMLElement && active.closest("[hidden]")))
    ) {
      queueHeading?.focus({ preventScroll: true });
    }
    return result;
  };
  const rowActions: ItemActions = {
    ...actions,
    approve: (item) => settle(() => actions.approve(item)),
    markPosted: (item, url) => settle(() => actions.markPosted(item, url)),
    dismiss: (item) => settle(() => actions.dismiss(item)),
    retry: (item) => settle(() => actions.retry(item)),
    stop: (item) => settle(() => actions.stop(item)),
    postNow: (item) => settle(() => actions.postNow(item)),
    takeDown: (item) => settle(() => actions.takeDown(item)),
  };
  const row = (item: Accessor<MarketingItem>) => {
    const itemId = item().id;
    return (
      <Show
        when={feedRowKind(item()) === "post"}
        fallback={
          <FeedReceipt
            item={item()}
            now={now()}
            timeZone={timeZone()}
            destinations={destinations()}
            actions={rowActions}
            hidden={!visible().has(item().id)}
            reviewable
            onRetain={(keep) => retain(itemId, keep)}
          />
        }
      >
        <FeedPost
          item={item()}
          botId={props.bot.id}
          brand={feed()?.brand}
          destinations={destinations()}
          timeZone={timeZone()}
          now={now()}
          actions={rowActions}
          onOpenPage={props.onOpenPage}
          discloseAi={discloseAi()}
          compact
          hidden={!visible().has(item().id)}
          onRetain={(keep) => retain(itemId, keep)}
          onOpenPost={props.onOpenPost}
        />
      </Show>
    );
  };
  const revokeGrant = (grant: StandingGrant) =>
    actions.act(grant.id, async () => {
      const { grant: saved } = await rpc.grants.revoke({ botId: props.bot.id, id: grant.id });
      ledger.placeGrant(saved);
    });
  const clearFilters = () => {
    setQuery("");
    setChannel("all");
    setStatus("all");
  };
  const filtering = () =>
    query().trim() !== "" || channel() !== "all" || (view() === "history" && status() !== "all");

  return (
    <section class="cmo-feed" aria-labelledby={headingId} data-item-scope="">
      <header class="cmo-feed-head">
        <div class="cmo-feed-title-row">
          <h2 id={headingId} tabindex={-1}>
            Feed
          </h2>
          <div class="cmo-feed-head-actions">
            <NotifySwitch />
            <Show when={feed()}>
              <button
                type="button"
                class="btn quiet cmo-feed-controls-toggle"
                aria-label="Feed controls"
                aria-expanded={controls()}
                aria-controls={`${headingId}-controls`}
                data-attention={attention() ? "" : undefined}
                onClick={() => setControls((value) => !value)}
              >
                <span class="cmo-feed-control-dot" aria-hidden="true" />
                {autopilotLabel() ?? "Controls"}
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m7 8 3 3 3-3" />
                </svg>
              </button>
            </Show>
          </div>
        </div>
        <Show when={feed()}>
          <fieldset class="cmo-feed-navigation">
            <legend class="sr-only">Feed views</legend>
            <For each={FEED_VIEWS}>
              {(name) => (
                <button
                  type="button"
                  class="cmo-feed-view"
                  aria-label={VIEW_NAMES[name]}
                  aria-pressed={view() === name}
                  aria-controls={`${headingId}-queue`}
                  onClick={() => setView(name)}
                >
                  {VIEW_NAMES[name]}
                  <span>{itemsIn(name).length}</span>
                </button>
              )}
            </For>
          </fieldset>
          <div class="cmo-feed-filters">
            <label class="cmo-feed-search">
              <SearchGlyph />
              <input
                type="search"
                aria-label="Search feed"
                placeholder="Search feed"
                maxlength={200}
                value={query()}
                onInput={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <select
              class="cmo-feed-filter"
              aria-label="Channel"
              value={channel()}
              onChange={(event) =>
                setChannel(event.currentTarget.value as MarketingItemChannel | "all")
              }
            >
              <option value="all">All channels</option>
              <For each={channels()}>
                {(name) => <option value={name}>{channelName(name)}</option>}
              </For>
            </select>
            <Show when={view() === "history"}>
              <select
                class="cmo-feed-filter"
                aria-label="Status"
                value={status()}
                onChange={(event) => setStatus(event.currentTarget.value)}
              >
                <option value="all">All statuses</option>
                <option value="published">Published</option>
                <option value="draft">Drafts</option>
                <option value="failed">Failed</option>
                <option value="removed">Removed</option>
              </select>
            </Show>
          </div>
        </Show>
      </header>
      <div class="cmo-feed-body">
        <Switch>
          <Match when={ledger.state() === "failed"}>
            <div class="cmo-feed-load-error" role="alert">
              <p>Couldn’t load the feed.</p>
              <button type="button" class="btn quiet" onClick={() => ledger.reload()}>
                Try again
              </button>
            </div>
          </Match>
          <Match when={ledger.state() === "loading"}>
            <p class="cmo-feed-loading" role="status">
              Loading feed…
            </p>
          </Match>
          <Match when={feed()}>
            <div id={`${headingId}-controls`} class="cmo-feed-controls" hidden={!controls()}>
              <dl class="cmo-feed-strip" aria-label="Feed summary">
                <div>
                  <dt>Runs today</dt>
                  <dd>
                    {feed()!.runsToday} <small>of {feed()!.runsCap}</small>
                  </dd>
                </div>
                <div>
                  <dt>Edit-free</dt>
                  <dd>{editFree()}</dd>
                </div>
              </dl>
              <Show when={ledger.autopilot()}>
                {(current) => (
                  <AutopilotCard
                    botId={props.bot.id}
                    view={current()}
                    now={now()}
                    modelConnected={props.modelConnected ?? true}
                    destinations={destinations()}
                    onView={ledger.placeAutopilot}
                    onOpenConnections={props.onOpenConnections}
                    onOpenComputer={props.onOpenComputer}
                    onOpenPlans={props.onOpenPlans}
                  />
                )}
              </Show>
              <Show when={activeGrants().length > 0}>
                <section class="cmo-feed-section" aria-labelledby={`${headingId}-grants`}>
                  <h3 id={`${headingId}-grants`}>Standing grants</h3>
                  <ul class="cmo-feed-receipts">
                    <For each={activeGrants()}>
                      {(grant) => (
                        <GrantRow
                          grant={grant}
                          now={now()}
                          destinations={destinations()}
                          busy={actions.busy(grant.id)}
                          failure={actions.failure(grant.id)}
                          onRevoke={() => void revokeGrant(grant)}
                        />
                      )}
                    </For>
                  </ul>
                </section>
              </Show>
            </div>
            <section
              id={`${headingId}-queue`}
              class="cmo-feed-queue"
              aria-labelledby={`${headingId}-queue-title`}
            >
              <div class="cmo-feed-queue-head">
                <h3 id={`${headingId}-queue-title`} ref={queueHeading} tabindex={-1}>
                  {VIEW_NAMES[view()]}
                </h3>
                <span class="cmo-feed-result-count">
                  {filtered().length === 0
                    ? "0 items"
                    : `${Math.min(limit(), filtered().length)} of ${filtered().length}`}
                </span>
              </div>
              <Show when={filtered().length === 0}>
                <div class="cmo-feed-blank">
                  <span class="cmo-feed-empty-mark" aria-hidden="true">
                    {filtering() ? "⌕" : "✓"}
                  </span>
                  <p>
                    {filtering()
                      ? "No matching items."
                      : view() === "needs"
                        ? "Nothing needs you."
                        : view() === "going"
                          ? "Nothing going out."
                          : "Nothing yet."}
                  </p>
                  <Show when={filtering()}>
                    <button type="button" class="text-btn" onClick={clearFilters}>
                      Clear filters
                    </button>
                  </Show>
                </div>
              </Show>
              <ul class="cmo-feed-items">
                <For each={rendered()}>{(id) => <Show when={all().get(id)}>{row}</Show>}</For>
              </ul>
              <Show when={filtered().length > limit()}>
                <button
                  type="button"
                  class="btn quiet cmo-feed-more"
                  onClick={() => setLimit((value) => value + FEED_PAGE_SIZE)}
                >
                  Show more<span>{filtered().length - limit()}</span>
                </button>
              </Show>
              <Show when={view() === "history" && shipped().length >= MARKETING_FEED_SHIPPED_MAX}>
                <p class="cmo-feed-history-note">Latest {shipped().length} items</p>
              </Show>
            </section>
            <p class="cmo-feed-toast" role="status" data-open={actions.toast() ? "" : undefined}>
              {actions.toast()}
            </p>
          </Match>
        </Switch>
      </div>
    </section>
  );
}

/**
 * Notify me: one notification a day when posts need the owner, asked for only
 * when the owner turns it on. A refusal in system settings is said on the switch.
 */
function NotifySwitch() {
  const id = createUniqueId();
  const [permission, setPermission] = createSignal<NotifyPermission>(notifyPermission());
  const [enabled, setEnabled] = createSignal(notifyEnabled() && permission() === "granted");
  const denied = () => permission() === "denied";
  const toggle = async () => {
    if (enabled()) {
      setNotifyEnabled(false);
      setEnabled(false);
      return;
    }
    const answer = await requestNotifyPermission();
    setPermission(answer);
    const on = answer === "granted";
    setNotifyEnabled(on);
    setEnabled(on);
  };
  return (
    <Show when={permission() !== "unsupported"}>
      <label class="cmo-feed-notify" for={id} data-denied={denied() ? "" : undefined}>
        <span>{denied() ? "Off in system settings" : "Notify me"}</span>
        <ToggleSwitch
          id={id}
          checked={enabled()}
          disabled={denied()}
          onChange={() => void toggle()}
        />
      </label>
    </Show>
  );
}

type GrantRowProps = {
  grant: StandingGrant;
  now: Date;
  destinations: readonly Destination[];
  busy: boolean;
  /** Why the last Revoke did not land, in fixed words. */
  failure: string | null;
  onRevoke: () => void;
};

/** A standing grant: what it lets out, where, how much of today's cap is used, and until when. */
function GrantRow(props: GrantRowProps) {
  const active = () => grantActive(props.grant, props.now);
  const until = () =>
    clockLabel(props.grant.expiresAt, { timeZone: effectiveTimeZone(), now: props.now });
  return (
    <li
      class="cmo-feed-receipt"
      data-item-id={props.grant.id}
      aria-label={`${grantScopeName(props.grant.scope)} at ${destinationName(props.destinations, props.grant.destinationId)}`}
      data-status={active() ? "active" : "expired"}
      aria-busy={props.busy}
    >
      <div class="cmo-feed-receipt-text">
        <p class="cmo-feed-receipt-title">
          {grantScopeName(props.grant.scope)}
          <Show when={!active()}>
            <span class="marketing-badge">Expired</span>
          </Show>
        </p>
        <div class="cmo-feed-receipt-meta">
          <span>To {destinationName(props.destinations, props.grant.destinationId)}</span>
          <span>
            {props.grant.usedToday ?? 0} of {props.grant.cap} today
          </span>
          <span>{active() ? `Until ${until()}` : `Ended ${until()}`}</span>
        </div>
        <Show when={props.failure}>
          {(text) => (
            <p class="cmo-feed-item-error" role="alert">
              {text()}
            </p>
          )}
        </Show>
      </div>
      <Show when={active()}>
        <button
          type="button"
          class="btn quiet cmo-feed-open"
          disabled={props.busy}
          onClick={() => props.onRevoke()}
        >
          Revoke
        </button>
      </Show>
    </li>
  );
}
