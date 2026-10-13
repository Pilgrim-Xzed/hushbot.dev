import type { AutopilotView, Destination, MarketingFeed, StandingGrant } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { rememberCmoBrand } from "./cmo-brand";
import { dropItem, feedHas, goesOutAt, goingOutOf, placeItem } from "./feed";
import type { ItemActions } from "./item-actions";
import { createItemActions } from "./item-actions";
import { rpc } from "./rpc";
import { createEventListener } from "./solid";

/*
 * A CMO's work ledger as one store: what `feed.get` says, the grants and
 * destination names that dress it, the autopilot it runs under, and the row
 * actions over it. The Feed and every other view of the ledger read it here,
 * so they agree on what needs the owner, what is going out and what shipped.
 * It reads again when a run finished (`epoch`), when the window comes back,
 * when another view of the same ledger acted on it, once just after the
 * soonest post in Going out was due, and a few times while a post is sending;
 * nothing else polls.
 */

/** While anything is going out, its times re-read this often. */
export const LEDGER_TICK_MS = 60_000;
/** The ledger reads again this long after the soonest time something goes out. */
export const LEDGER_DUE_SLACK_MS = 30_000;
/** The longest delay a timer keeps; a later time waits in steps of this. */
const TIMER_MAX_MS = 2_147_483_647;
/**
 * While a post shows Sending…, the ledger reads again after each of these
 * waits in turn until it lands; after the last, focus and runs bring it.
 */
export const LEDGER_SENDING_MS = [3_000, 6_000, 12_000, 24_000, 48_000] as const;

/**
 * The owner's last action on a ledger, as every open store of that bot hears
 * it: the Feed and the Space's Library each hold one, and one acting must not
 * leave the other showing what was.
 */
const [ledgerWrite, setLedgerWrite] = createSignal<{ botId: string; from: symbol } | null>(null, {
  equals: false,
});

export type LedgerState = "loading" | "ready" | "failed";

export type LedgerFeed = {
  feed: Accessor<MarketingFeed | null>;
  /** The standing grants in force or ended; empty until read, or when that read failed. */
  grants: Accessor<readonly StandingGrant[]>;
  /** Names for the items' destinations; empty until read, and their ids stand in. */
  destinations: Accessor<readonly Destination[]>;
  /**
   * Loading until the first read lands; failed when that read failed. A later
   * read that fails keeps the ledger it had: the rows stay as last read.
   */
  state: Accessor<LedgerState>;
  reload: () => void;
  /** The time the rows read against: re-read with every load, and each minute while anything goes out. */
  now: Accessor<Date>;
  actions: ItemActions;
  /** A grant as the server returned it after an action. */
  placeGrant: (grant: StandingGrant) => void;
  /**
   * The autopilot the ledger runs under (`autopilot.get`), read on the same
   * triggers as the ledger. Null while it loads, when it failed, and on an
   * older API without it: the Autopilot card then stays hidden.
   */
  autopilot: Accessor<AutopilotView | null>;
  /** The view an owner action on the Autopilot card returned. */
  placeAutopilot: (view: AutopilotView) => void;
};

export type LedgerFeedOptions = {
  /** Bumped when a run of the CMO, or of one of its task sessions, completed. */
  epoch?: Accessor<number> | undefined;
};

/** The ledger of `botId`, the root CMO; owned by the calling scope. */
export function createLedgerFeed(
  botId: Accessor<string>,
  options: LedgerFeedOptions = {},
): LedgerFeed {
  // Memos, so only a new id or epoch reads again: an accessor over a shared record, such as
  // every CMO's epochs, would rerun for its neighbours' changes too.
  const bot = createMemo(botId);
  const [feed, setFeed] = createSignal<MarketingFeed | null>(null);
  const [grants, setGrants] = createSignal<readonly StandingGrant[]>([]);
  const [destinations, setDestinations] = createSignal<readonly Destination[]>([]);
  const [autopilot, setAutopilot] = createSignal<AutopilotView | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const reload = () => setAttempt((count) => count + 1);
  const self = Symbol("ledger");
  /** Tells the bot's other open ledgers that this one changed what they show. */
  const announce = () => setLedgerWrite({ botId: untrack(bot), from: self });
  /** Rows and grants an action placed: a read that began before one may predate it. */
  let writes = 0;
  /** The same for the autopilot view: an owner action, or a row action that moved its counts. */
  let autopilotWrites = 0;
  const [autopilotAttempt, setAutopilotAttempt] = createSignal(0);
  const reloadAutopilot = () => {
    autopilotWrites += 1;
    setAutopilotAttempt((count) => count + 1);
    announce();
  };
  const actions = createItemActions({
    botId: bot,
    place: (item) => {
      writes += 1;
      setFeed((current) => (current ? placeItem(current, item) : current));
      announce();
    },
    drop: (id) => {
      writes += 1;
      setFeed((current) => (current ? dropItem(current, id) : current));
      announce();
    },
    reload,
    changed: reloadAutopilot,
  });

  let shownFor: string | undefined;
  createEffect(
    on([bot, attempt], ([id]) => {
      let cancelled = false;
      // Another bot's ledger never shows, nor is acted on, while this one loads.
      if (shownFor !== id) {
        shownFor = id;
        batch(() => {
          setFeed(null);
          setGrants([]);
          setDestinations([]);
          setAutopilot(null);
        });
      }
      setFailed(false);
      const began = writes;
      /**
       * An action's row landed after this read began, so the read may predate
       * it: showing it would bring back a sent post. It reads anew instead.
       */
      const overtaken = () => {
        if (writes === began) return false;
        reload();
        return true;
      };
      rpc.feed
        .get({ botId: id })
        .then((loaded) => {
          if (cancelled || overtaken()) return;
          setFeed(loaded);
          // The CMO's chats preview as this brand too, task chats included.
          rememberCmoBrand(id, loaded.brand);
          actions.reloaded(
            (asked) => feedHas(loaded, asked) || grants().some((grant) => grant.id === asked),
          );
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
      // Grants and destination names dress the ledger; without them it still reads.
      rpc.grants
        .list({ botId: id })
        .then((loaded) => {
          if (cancelled || overtaken()) return;
          setGrants(loaded.grants);
        })
        .catch(() => {});
      rpc.connections
        .list({ botId: id })
        .then((loaded) => {
          if (!cancelled) setDestinations(loaded.destinations);
        })
        .catch(() => {});
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  // The autopilot view, on every read of the ledger and after the actions that move it.
  createEffect(
    on([bot, attempt, autopilotAttempt], ([id]) => {
      let cancelled = false;
      const began = autopilotWrites;
      // An older API has no `autopilot`: the call fails (or the client lacks it) and the card
      // stays hidden. A later read that fails keeps the view it had, as the ledger does.
      const read = async () => rpc.autopilot.get({ botId: id });
      read()
        .then((loaded) => {
          // A view an owner action returned after this read began is the newer one.
          if (!cancelled && autopilotWrites === began) setAutopilot(loaded);
        })
        .catch(() => {});
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  // A run finished: what it proposed or sent shows without a reload.
  const epoch = options.epoch;
  if (epoch) createEffect(on(createMemo(epoch), reload, { defer: true }));

  // Another view of this ledger acted: what it placed shows here too, in one read however
  // many rows and counts that action moved.
  let readQueued = false;
  createEffect(
    on(
      ledgerWrite,
      (write) => {
        if (!write || write.from === self || write.botId !== untrack(bot) || readQueued) return;
        readQueued = true;
        queueMicrotask(() => {
          readQueued = false;
          reload();
        });
      },
      { defer: true },
    ),
  );

  // Back to the window: whatever moved while the owner was away shows.
  const reloadIfVisible = () => {
    if (document.visibilityState !== "hidden") reload();
  };
  createEventListener(window, "focus", reloadIfVisible);
  createEventListener(document, "visibilitychange", reloadIfVisible);

  // Once the soonest post in Going out is due, read what became of it.
  createEffect(() => {
    const value = feed();
    if (!value) return;
    const current = new Date();
    const due = goingOutOf(value).flatMap((item) => {
      const at = goesOutAt(item, current);
      return at ? [Date.parse(at)] : [];
    });
    if (due.length === 0) return;
    const wait = Math.min(Math.min(...due) + LEDGER_DUE_SLACK_MS - current.getTime(), TIMER_MAX_MS);
    const timer = setTimeout(reload, wait);
    onCleanup(() => clearTimeout(timer));
  });

  // A post sent on a tap, or due, shows Sending… until its adapter answers, seconds later:
  // read again until it lands, a little later each time.
  let sendingReads = 0;
  createEffect(() => {
    // Each read starts the next wait, whether or not what it brought differs.
    attempt();
    const value = feed();
    const current = new Date();
    const sending =
      value !== null &&
      goingOutOf(value).some((item) => item.path === "api" && goesOutAt(item, current) === null);
    if (!sending) {
      sendingReads = 0;
      return;
    }
    const wait = LEDGER_SENDING_MS[sendingReads];
    if (wait === undefined) return;
    const timer = setTimeout(() => {
      sendingReads += 1;
      reload();
    }, wait);
    onCleanup(() => clearTimeout(timer));
  });

  // "Goes out 10:30 AM" turns to Sending… on time, and today's times keep their day.
  const [tick, setTick] = createSignal(0);
  const goingOut = createMemo(() => {
    const value = feed();
    return value ? goingOutOf(value).length > 0 : false;
  });
  createEffect(() => {
    if (!goingOut()) return;
    const timer = setInterval(() => setTick((count) => count + 1), LEDGER_TICK_MS);
    onCleanup(() => clearInterval(timer));
  });
  const now = createMemo(on([feed, tick], () => new Date()));

  const state = (): LedgerState => (feed() ? "ready" : failed() ? "failed" : "loading");
  const placeGrant = (grant: StandingGrant) => {
    writes += 1;
    setGrants((current) => current.map((entry) => (entry.id === grant.id ? grant : entry)));
    announce();
  };

  const placeAutopilot = (view: AutopilotView) => {
    autopilotWrites += 1;
    setAutopilot(view);
    announce();
  };

  return {
    feed,
    grants,
    destinations,
    state,
    reload,
    now,
    actions,
    placeGrant,
    autopilot,
    placeAutopilot,
  };
}
