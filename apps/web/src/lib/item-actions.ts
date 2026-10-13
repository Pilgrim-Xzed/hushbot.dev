import type { MarketingItem, TakeDownFailure } from "@hush/contracts";
import { TAKE_DOWN_FAILURES } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { Accessor } from "solid-js";
import { createSignal, onCleanup } from "solid-js";
import { inFlight } from "./connections";
import type { ItemFailure } from "./feed";
import { clockLabel, FAILURE_COPY } from "./feed";
import { channelName } from "./item-urls";
import { rpc } from "./rpc";
import { effectiveTimeZone } from "./time-zone";

/*
 * What the owner can do to a ledger row, wherever the row shows: each action
 * keeps its row busy while it runs, and leaves fixed words on the row (or in
 * the toast) when it does not land. The Feed and every other view of the
 * ledger share one set, so a row reads and behaves the same everywhere.
 */

/** How long a toast stays: long enough to read four words. */
export const TOAST_MS = 2600;

export type ItemActions = {
  /** An action on the row is under way. */
  busy: (id: string) => boolean;
  /** Why the row's last action did not land, in fixed words; null when it did. */
  failure: (id: string) => string | null;
  /** A fixed line an action left on the row, such as its account having gone. */
  notice: (id: string) => string | null;
  /** The toast: words with no row left to carry them, or a short confirmation. */
  toast: Accessor<string | null>;
  showToast: (text: string) => void;
  /** Post or Publish: a proposal → authorized, on its way; or handed back when its account went. */
  approve: (item: MarketingItem) => Promise<boolean>;
  /** Resolves true once the server kept the new body. */
  edit: (item: MarketingItem, body: string) => Promise<boolean>;
  /** The owner's "I posted it", with the post's link as the receipt. */
  markPosted: (item: MarketingItem, url: string) => Promise<boolean>;
  /** Not now: the row leaves the ledger's views. */
  dismiss: (item: MarketingItem) => Promise<boolean>;
  /** Try again: failed → authorized; the row moves from Shipped to Going out. */
  retry: (item: MarketingItem) => Promise<boolean>;
  /** Stop in Going out: an autopilot item goes back to Needs you, held "You stopped it". */
  stop: (item: MarketingItem) => Promise<boolean>;
  /** Post now (Publish now) in Going out: an autopilot item goes out now, as the owner's approval. */
  postNow: (item: MarketingItem) => Promise<boolean>;
  /**
   * Take down a shipped item: an X post or thread is deleted, a live article
   * goes back to draft. A provider's failure is said in the toast, by reason.
   */
  takeDown: (item: MarketingItem) => Promise<boolean>;
  /** Runs any other action on a row by its id (a grant's Revoke) the same way. */
  act: (
    id: string,
    run: () => Promise<void>,
    refusal?: ItemFailure,
    reloadOnRefusal?: boolean,
  ) => Promise<boolean>;
  /**
   * After a load: when the row whose failed action asked for it is gone, its
   * words go to the toast, since there is no row left to carry them.
   */
  reloaded: (has: (id: string) => boolean) => void;
};

export type ItemActionsOptions = {
  botId: Accessor<string>;
  /** The ledger with one row as the server returned it after an action. */
  place: (item: MarketingItem) => void;
  /** The ledger without a row. */
  drop: (id: string) => void;
  /** Reads the ledger again. */
  reload: () => void;
  /** Stop, Post now or Take down landed: what the Autopilot card counts may have moved. */
  changed?: (() => void) | undefined;
};

/** Why a take down failed, from the typed error; null for any other failure. */
export function takeDownReason(error: unknown): TakeDownFailure | null {
  if (!(error instanceof ORPCError) || error.code !== "TAKE_DOWN_FAILED") return null;
  const reason = (error.data as { reason?: unknown } | undefined)?.reason;
  return TAKE_DOWN_FAILURES.find((known) => known === reason) ?? null;
}

/** The toast for a failed take down: reconnect the account, or try again. */
export function takeDownToast(
  item: Pick<MarketingItem, "channel">,
  reason: TakeDownFailure,
): string {
  if (reason === "auth")
    return `Reconnect ${item.channel === "x" ? "X" : "your blog"} to take it down.`;
  return "Couldn’t take it down. Try again.";
}

/** The attribute a view of the ledger carries; each row in it carries `data-item-id`. */
export const ITEM_SCOPE_ATTRIBUTE = "data-item-scope";

/**
 * Keeps keyboard focus through one row's action. A busy row disables the
 * pressed button, which drops focus to the page; the row may then move (Stop,
 * Post now: to another section) or lose that button (Take down). Once the
 * action settles, focus goes back to the button while it is still there and
 * usable, else to the row itself wherever it now stands in the same view,
 * without scrolling. Nothing moves when focus was elsewhere to begin with, or
 * the owner put it somewhere else meanwhile.
 */
function keepFocus(id: string): () => void {
  const before = typeof document === "undefined" ? null : document.activeElement;
  if (!(before instanceof HTMLElement) || before === document.body) return () => {};
  const scope = before.closest<HTMLElement>(`[${ITEM_SCOPE_ATTRIBUTE}]`);
  return () => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== before) return;
    if (before.isConnected && !before.matches(":disabled")) {
      if (active !== before) before.focus({ preventScroll: true });
      return;
    }
    if (!scope?.isConnected) return;
    const row = [...scope.querySelectorAll<HTMLElement>("[data-item-id]")].find(
      (element) => element.dataset.itemId === id,
    );
    if (!row) return;
    if (!row.hasAttribute("tabindex")) row.tabIndex = -1;
    row.focus({ preventScroll: true });
  };
}

/** One set of row actions over a ledger the caller holds; owned by the calling scope. */
export function createItemActions(options: ItemActionsOptions): ItemActions {
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = createSignal<Readonly<Record<string, ItemFailure>>>({});
  const [notices, setNotices] = createSignal<Readonly<Record<string, string>>>({});
  const [toast, setToast] = createSignal<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(toastTimer));
  const showToast = (text: string) => {
    clearTimeout(toastTimer);
    setToast(text);
    toastTimer = setTimeout(() => setToast(null), TOAST_MS);
  };

  /** The row whose failed action asked for the next load. */
  let reloadedFor: string | null = null;

  const busy = (id: string, on: boolean) =>
    setPending((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const fail = (id: string, failure: ItemFailure | null) =>
    setFailures((current) => {
      const { [id]: _, ...rest } = current;
      return failure ? { ...rest, [id]: failure } : rest;
    });
  const failureText = (id: string) => {
    const failure = failures()[id];
    return failure ? FAILURE_COPY[failure] : null;
  };
  const note = (id: string, text: string | null) =>
    setNotices((current) => {
      const { [id]: _, ...rest } = current;
      return text ? { ...rest, [id]: text } : rest;
    });
  /**
   * The row's action could not land. A stale version means the ledger moved
   * on: it reloads. A refusal reads as the action's own fixed words; a
   * refused Post reloads too, since the refusal may itself have moved the
   * item on (an article whose page changed goes stale).
   */
  const settle = (
    id: string,
    error: unknown,
    refusal: ItemFailure = "refused",
    reloadOnRefusal = false,
  ) => {
    const code = error instanceof ORPCError ? error.code : null;
    fail(id, code === "CONFLICT" ? "changed" : code === "BAD_REQUEST" ? refusal : "failed");
    if (code === "CONFLICT" || (code === "BAD_REQUEST" && reloadOnRefusal)) {
      reloadedFor = id;
      options.reload();
    }
  };
  /** Runs one row's action with the row busy and its last failure cleared. */
  const act = async (
    id: string,
    run: () => Promise<void>,
    refusal?: ItemFailure,
    reloadOnRefusal?: boolean,
  ) => {
    const refocus = keepFocus(id);
    busy(id, true);
    fail(id, null);
    try {
      await run();
      return true;
    } catch (error) {
      settle(id, error, refusal, reloadOnRefusal);
      return false;
    } finally {
      busy(id, false);
      refocus();
    }
  };

  const approve = (item: MarketingItem) =>
    act(
      item.id,
      async () => {
        note(item.id, null);
        const { item: saved } = await rpc.items.approve({
          botId: options.botId(),
          id: item.id,
          version: item.version,
        });
        options.place(saved);
        if (inFlight(saved)) showToast("Sending.");
        else if (saved.path === "handoff")
          note(saved.id, `${channelName(saved.channel)} isn’t connected. Post it yourself.`);
      },
      "refused",
      true,
    );

  const edit = (item: MarketingItem, body: string) =>
    act(item.id, async () => {
      const { item: saved } = await rpc.items.edit({
        botId: options.botId(),
        id: item.id,
        version: item.version,
        body,
      });
      options.place(saved);
      // An autopilot item keeps its place in Going out, and its time.
      const at = saved.status === "scheduled" ? saved.scheduledFor : undefined;
      showToast(
        at
          ? `Saved. It goes out ${clockLabel(at, { timeZone: effectiveTimeZone(), now: new Date() })}.`
          : "Saved.",
      );
    });

  const markPosted = (item: MarketingItem, url: string) =>
    act(
      item.id,
      async () => {
        const { item: saved } = await rpc.items.markPosted({
          botId: options.botId(),
          id: item.id,
          url,
          version: item.version,
        });
        options.place(saved);
      },
      "link",
    );

  const dismiss = (item: MarketingItem) =>
    act(item.id, async () => {
      await rpc.items.dismiss({ botId: options.botId(), id: item.id, version: item.version });
      options.drop(item.id);
    });

  const retry = (item: MarketingItem) =>
    act(item.id, async () => {
      const { item: saved } = await rpc.items.retry({
        botId: options.botId(),
        id: item.id,
        version: item.version,
      });
      options.place(saved);
    });

  const stop = (item: MarketingItem) =>
    act(
      item.id,
      async () => {
        const { item: saved } = await rpc.items.stop({
          botId: options.botId(),
          id: item.id,
          version: item.version,
        });
        options.place(saved);
        showToast("Stopped. It’s in Needs you.");
        options.changed?.();
      },
      "refused",
      true,
    );

  const postNow = (item: MarketingItem) =>
    act(
      item.id,
      async () => {
        const { item: saved } = await rpc.items.postNow({
          botId: options.botId(),
          id: item.id,
          version: item.version,
        });
        options.place(saved);
        showToast("Sending.");
        options.changed?.();
      },
      "refused",
      true,
    );

  const takeDown = async (item: MarketingItem) => {
    let refused = false;
    const landed = await act(item.id, async () => {
      try {
        const { item: saved } = await rpc.items.takeDown({
          botId: options.botId(),
          id: item.id,
          version: item.version,
        });
        options.place(saved);
        options.changed?.();
      } catch (error) {
        const reason = takeDownReason(error);
        if (!reason) throw error;
        // The provider's own words never show: the reason picks fixed ones.
        refused = true;
        showToast(takeDownToast(item, reason));
      }
    });
    return landed && !refused;
  };

  const reloaded = (has: (id: string) => boolean) => {
    const asked = reloadedFor;
    reloadedFor = null;
    if (!asked || has(asked)) return;
    const text = failureText(asked);
    fail(asked, null);
    if (text) showToast(text);
  };

  return {
    busy: (id) => pending().has(id),
    failure: failureText,
    notice: (id) => notices()[id] ?? null,
    toast,
    showToast,
    approve,
    edit,
    markPosted,
    dismiss,
    retry,
    stop,
    postNow,
    takeDown,
    act,
    reloaded,
  };
}
