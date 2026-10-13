import type {
  Bot,
  Destination,
  MarketingItem,
  MarketingItemChannel,
  StandingGrant,
} from "@hush/contracts";
import { isCardGrantScope } from "@hush/contracts";
import type { Accessor } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
} from "solid-js";
import { AutopilotCard } from "./AutopilotCard";
import { FeedPost } from "./FeedPost";
import { FeedReceipt } from "./FeedReceipt";
import { destinationName, grantActive, grantScopeName } from "./lib/connections";
import { clockLabel, feedRowKind, goingOutOf, needsYouOf, shippedOf } from "./lib/feed";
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
import { ChannelGlyph } from "./MarketingReview";
import { ToggleSwitch } from "./ScheduleView";
import { WeekCard } from "./WeekCard";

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
  onOpenConnections?: (() => void) | undefined;
  /** Opens the bot's computer, where a run stopped at a human check. */
  onOpenComputer?: (() => void) | undefined;
  /** The existing See plans action, for runs a plan's end paused. */
  onOpenPlans?: (() => void) | undefined;
};

/**
 * The CMO's work ledger: the autopilot it runs under, this week's review
 * and plan (This week, once the first weekly review ran), what needs the owner
 * (proposals one tap sends, copy to post by hand), what is going out (an
 * autopilot post as it will look, with Stop), what shipped (receipts,
 * liveness, Take down), the standing grants in force, and today's runs.
 * Reading and the owner's own receipts cost no compute, so nothing is gated.
 */
export function CmoFeed(props: CmoFeedProps) {
  const headingId = createUniqueId();
  const ledger = createLedgerFeed(() => props.bot.id, { epoch: () => props.epoch ?? 0 });
  const { feed, grants, destinations, now, actions } = ledger;
  const timeZone = () => effectiveTimeZone();
  const needsYou = () => {
    const value = feed();
    return value ? needsYouOf(value) : [];
  };
  const goingOut = () => {
    const value = feed();
    return value ? goingOutOf(value) : [];
  };
  const shipped = () => {
    const value = feed();
    return value ? shippedOf(value) : [];
  };
  // What the owner has seen need them: a notification says only that more do.
  createEffect(() => {
    if (feed()) noteNeedsYou(props.bot.id, needsYou().length);
  });
  // Card grants only: an autopilot mandate is the Autopilot card's, never a row here.
  const activeGrants = () =>
    grants().filter((grant) => grant.revokedAt === null && isCardGrantScope(grant.scope));
  /** Live articles end with the AI line: an article in the Feed says so. */
  const discloseAi = () => ledger.autopilot()?.settings.discloseAi ?? false;
  /**
   * What needs the owner, by channel, channels in order of their newest item.
   * Channels and rows are keyed by name and id, not by object: a row the
   * server returned anew keeps its place, and another row's open editor, its
   * focus and what was typed, survive any action or reload.
   */
  const channels = createMemo(() => [...new Set(needsYou().map((item) => item.channel))]);
  const needsYouById = createMemo(() => new Map(needsYou().map((item) => [item.id, item])));
  const idsIn = (channel: MarketingItemChannel) =>
    needsYou()
      .filter((item) => item.channel === channel)
      .map((item) => item.id);
  const editFree = () => {
    const rate = feed()?.editFreeRate;
    return rate === null || rate === undefined ? "—" : `${Math.round(rate * 100)}%`;
  };

  /** A row the owner acts on; the item is read anew as the server returns it. */
  const post = (item: Accessor<MarketingItem>) => (
    <FeedPost
      item={item()}
      botId={props.bot.id}
      brand={feed()?.brand}
      destinations={destinations()}
      timeZone={timeZone()}
      now={now()}
      actions={actions}
      onOpenPage={props.onOpenPage}
      discloseAi={discloseAi()}
    />
  );
  /**
   * A row of Going out or Shipped, drawn as `feedRowKind` says: an autopilot
   * post the owner can still stop as the post, everything else as a receipt.
   * Rows are keyed by id, as Needs you's are: an open editor on a post in
   * Going out survives a reload.
   */
  const row = (item: Accessor<MarketingItem>) => (
    <Show
      when={feedRowKind(item()) === "post"}
      fallback={
        <FeedReceipt
          item={item()}
          now={now()}
          timeZone={timeZone()}
          destinations={destinations()}
          actions={actions}
        />
      }
    >
      {post(item)}
    </Show>
  );
  const goingOutById = createMemo(() => new Map(goingOut().map((item) => [item.id, item])));
  const shippedById = createMemo(() => new Map(shipped().map((item) => [item.id, item])));
  const idsOf = (items: readonly MarketingItem[]) => items.map((item) => item.id);

  const revokeGrant = (grant: StandingGrant) =>
    actions.act(grant.id, async () => {
      const { grant: saved } = await rpc.grants.revoke({ botId: props.bot.id, id: grant.id });
      ledger.placeGrant(saved);
    });

  return (
    <section class="cmo-feed" aria-labelledby={headingId} data-item-scope="">
      <header class="cmo-feed-head">
        <h2 id={headingId} tabindex={-1}>
          Feed
        </h2>
        <Show when={feed()}>
          {(value) => (
            <div class="cmo-feed-strip-row">
              <dl class="cmo-feed-strip" aria-label="Feed summary">
                <div>
                  <dt>Needs you</dt>
                  <dd>{needsYou().length}</dd>
                </div>
                <div>
                  <dt>Shipped</dt>
                  <dd>{shipped().length}</dd>
                </div>
                <div>
                  <dt>Runs today</dt>
                  <dd>
                    {value().runsToday} <small>of {value().runsCap}</small>
                  </dd>
                </div>
                <div>
                  <dt>Edit-free</dt>
                  <dd>{editFree()}</dd>
                </div>
              </dl>
              <NotifySwitch />
            </div>
          )}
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
            <Show when={ledger.autopilot()}>
              {(view) => (
                <AutopilotCard
                  botId={props.bot.id}
                  view={view()}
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
            <WeekCard feed={feed()} now={now()} onOpenResults={props.onOpenPage} />
            <section class="cmo-feed-section" aria-labelledby={`${headingId}-needs`}>
              <h3 id={`${headingId}-needs`}>Needs you</h3>
              <Show
                when={channels().length > 0}
                fallback={<p class="cmo-feed-empty">Nothing needs you.</p>}
              >
                <For each={channels()}>
                  {(channel) => (
                    <div class="cmo-feed-group">
                      <h4>
                        <ChannelGlyph channel={channel} />
                        {channelName(channel)}
                      </h4>
                      <ul class="cmo-feed-items">
                        <For each={idsIn(channel)}>
                          {(id) => <Show when={needsYouById().get(id)}>{post}</Show>}
                        </For>
                      </ul>
                    </div>
                  )}
                </For>
              </Show>
            </section>
            <Show when={goingOut().length > 0}>
              <section class="cmo-feed-section" aria-labelledby={`${headingId}-going`}>
                <h3 id={`${headingId}-going`}>Going out</h3>
                <ul class="cmo-feed-receipts">
                  <For each={idsOf(goingOut())}>
                    {(id) => <Show when={goingOutById().get(id)}>{row}</Show>}
                  </For>
                </ul>
              </section>
            </Show>
            <section class="cmo-feed-section" aria-labelledby={`${headingId}-shipped`}>
              <h3 id={`${headingId}-shipped`}>Shipped</h3>
              <Show
                when={shipped().length > 0}
                fallback={<p class="cmo-feed-empty">Nothing yet.</p>}
              >
                <ul class="cmo-feed-receipts">
                  <For each={idsOf(shipped())}>
                    {(id) => <Show when={shippedById().get(id)}>{row}</Show>}
                  </For>
                </ul>
              </Show>
            </section>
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
