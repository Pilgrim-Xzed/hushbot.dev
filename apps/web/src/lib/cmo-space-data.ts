import type { MarketingSpace } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { ContentEntry, LibraryFilter } from "./cmo-space-view";
import { contentEntries, NO_FILTER } from "./cmo-space-view";
import type { LedgerFeed } from "./ledger-feed";
import { createLedgerFeed } from "./ledger-feed";
import { rpc } from "./rpc";
import { createEventListener } from "./solid";

/*
 * The CMO Space's data: the Feed's own ledger store (`createLedgerFeed`, so
 * the Space and the Feed agree on what needs the owner, what is going out
 * and what shipped, and act on rows the same way) plus the Space read
 * (`marketingSpace.get`): post drafts on pages, article and video pages, the
 * archive. The ledger reads again on a run's end, the window's return and
 * once just after the soonest post goes out; the Space read on a run's end,
 * the window's return and a change to this Space. Nothing polls.
 */

export type SpaceState = "loading" | "ready" | "failed";

export type CmoSpaceData = LedgerFeed & {
  /** What the Space read returned; null until it lands, or when it failed (an older API). */
  space: Accessor<MarketingSpace | null>;
  /**
   * Loading until the first Space read settles; failed when it never landed.
   * A later read that fails keeps the copy it had.
   */
  spaceState: Accessor<SpaceState>;
  /** Every Library entry, in group order (`contentEntries`). */
  entries: Accessor<ContentEntry[]>;
  filter: Accessor<LibraryFilter>;
  setFilter: (filter: LibraryFilter) => void;
};

export type CmoSpaceDataOptions = {
  /** Bumped when a run of the CMO, or of one of its task sessions, completed: both read again. */
  epoch?: Accessor<number> | undefined;
  /** Bumped when this Space changed: the Space read runs again. */
  spaceEpoch?: Accessor<number> | undefined;
};

/** The Library's data for `botId`, the root CMO; owned by the calling scope. */
export function createCmoSpaceData(
  botId: Accessor<string>,
  options: CmoSpaceDataOptions = {},
): CmoSpaceData {
  const ledger = createLedgerFeed(botId, { epoch: options.epoch });
  const bot = createMemo(botId);
  const [space, setSpace] = createSignal<MarketingSpace | null>(null);
  const [settled, setSettled] = createSignal(false);
  const [attempt, setAttempt] = createSignal(0);
  const reloadSpace = () => setAttempt((count) => count + 1);

  let shownFor: string | undefined;
  createEffect(
    on([bot, attempt], ([id]) => {
      let cancelled = false;
      // Another CMO's drafts never show while this one's load.
      if (shownFor !== id) {
        shownFor = id;
        batch(() => {
          setSpace(null);
          setSettled(false);
        });
      }
      rpc.marketingSpace
        .get({ botId: id })
        .then((loaded) => {
          if (cancelled) return;
          batch(() => {
            setSpace(loaded);
            setSettled(true);
          });
        })
        .catch(() => {
          if (!cancelled) setSettled(true);
        });
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  // The ledger follows the run epoch itself; the Space read follows it and its own changes.
  for (const signal of [options.epoch, options.spaceEpoch]) {
    if (signal) createEffect(on(createMemo(signal), reloadSpace, { defer: true }));
  }
  const reloadIfVisible = () => {
    if (document.visibilityState !== "hidden") reloadSpace();
  };
  createEventListener(window, "focus", reloadIfVisible);
  createEventListener(document, "visibilitychange", reloadIfVisible);

  const spaceState = (): SpaceState => (space() ? "ready" : settled() ? "failed" : "loading");
  const entries = createMemo(() => {
    const feed = ledger.feed();
    return feed ? contentEntries(feed, space(), ledger.now()) : [];
  });
  const [filter, setFilter] = createSignal<LibraryFilter>(NO_FILTER);
  const reload = () => {
    ledger.reload();
    reloadSpace();
  };

  return { ...ledger, reload, space, spaceState, entries, filter, setFilter };
}
