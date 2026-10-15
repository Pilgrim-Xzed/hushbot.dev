import type { ComputerControl, ComputerStatus, EgressState, StreamFrame } from "@hush/contracts";
import type { Accessor } from "solid-js";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { lastSpoken } from "../message-content";
import { rpc } from "../rpc";
import { delay } from "../stream";
import { subscriptionRefusal } from "../subscription";
import type { BotChat, ChatGetOutput, WorkspaceStore } from "../workspace-store";

/** Wait before each baseline computer.status attempt; the last step repeats until one answers. */
export const COMPUTER_STATUS_DELAYS_MS = [0, 500, 1_000, 2_000, 5_000] as const;

/** A starting computer's status is re-read this often, in case its events stop. */
export const COMPUTER_BOOT_POLL_MS = 3_000;

/** The owner's own machine emits no status of its own; its reachability is polled this often. */
export const LOCAL_POLL_MS = 5_000;

export function computerStatusDelay(attempt: number): number {
  return COMPUTER_STATUS_DELAYS_MS[Math.min(attempt, COMPUTER_STATUS_DELAYS_MS.length - 1)] ?? 0;
}

/** The seqs of the newest computer.status, .control and .egress events seen for a bot. */
export type ComputerSeqs = { status: number; control: number; egress: number };

export type ComputerAnswer = {
  status: ComputerStatus;
  control?: ComputerControl;
  egress?: EgressState;
};

/**
 * A status answer (or a toggle's, which carries only some fields), minus
 * whatever a newer event reported after the question left: the stream carries
 * every transition, so it stays ahead of any answer that predates it. An
 * undefined field leaves the store's value alone.
 */
export function freshAnswer(
  asked: ComputerSeqs,
  seen: ComputerSeqs,
  answer: Partial<ComputerAnswer>,
): {
  status: ComputerStatus | undefined;
  control: ComputerControl | undefined;
  egress: EgressState | undefined;
} {
  return {
    status: seen.status > asked.status ? undefined : answer.status,
    control: seen.control > asked.control ? undefined : answer.control,
    egress: seen.egress > asked.egress ? undefined : answer.egress,
  };
}

export type ComputerSeqTracker = {
  /** Note a frame as it arrives, ahead of the store applying it. */
  note(frame: StreamFrame): void;
  of(botId: string): ComputerSeqs;
};

/** Per bot, never reset: seqs only ever grow, replays included. */
export function createComputerSeqs(): ComputerSeqTracker {
  const seqs = new Map<string, ComputerSeqs>();
  return {
    note(frame) {
      if (frame.kind !== "event") return;
      const { event } = frame;
      const field =
        event.type === "computer.status"
          ? "status"
          : event.type === "computer.control"
            ? "control"
            : event.type === "computer.egress"
              ? "egress"
              : null;
      if (!field) return;
      const current = seqs.get(frame.botId) ?? { status: 0, control: 0, egress: 0 };
      current[field] = Math.max(current[field], event.seq);
      seqs.set(frame.botId, current);
    },
    of(botId) {
      const current = seqs.get(botId);
      return current ? { ...current } : { status: 0, control: 0, egress: 0 };
    },
  };
}

export type ComputerSurface = "own" | "local";

export type ChatSessionOptions = {
  store: WorkspaceStore;
  seqs: ComputerSeqTracker;
  selectedId: Accessor<string | undefined>;
  /** Bumped by reselecting a failed bot; re-runs the snapshot. */
  attempt: Accessor<number>;
  /** The selection's snapshot arrived while it is still selected. */
  onSnapshot?: (botId: string, snapshot: ChatGetOutput) => void;
  /** The server refused a computer start for the plan. */
  onRefused: () => void;
};

export type ChatSession = {
  /** The selected bot's chat once its snapshot has been applied; null before. */
  chat: Accessor<BotChat | null>;
  /** The snapshot failed and nothing older is cached for the selection. */
  snapshotFailed: Accessor<boolean>;
  /** Bumps on every selection and cleanup; an answer compares to know it is stale. */
  generation(): number;
  /** Merge a computer answer unless newer events overtook it; false when the question failed. */
  readComputer(
    botId: string,
    ask: () => Promise<ComputerAnswer>,
    live: () => boolean,
  ): Promise<boolean>;
  /** Re-read the open chat's computer status (a failed screen frame, an app launch). */
  refreshComputer(): void;
  /** Merge a local ("your computer") status answer, unless the chat has moved on. */
  refreshLocal(botId: string): Promise<void>;
  /** A handoff result resyncs control like the event stream would, unless the chat has moved on. */
  applyHandoff(
    botId: string,
    generation: number,
    surface?: ComputerSurface,
  ): (result: { control: ComputerControl }) => void;
  /** The bot resumes as soon as its owner stops looking; fire-and-forget. */
  returnHeldControl(): void;
  /** Boot the bot's computer; one request per bot at a time. */
  startComputer(botId: string): Promise<void>;
  /** Re-read the selection's snapshot (after a reconnect) without touching the UI. */
  resnapshot(): void;
};

/**
 * Opens the selected bot's chat: shows what the store already has, asks for
 * the snapshot, then reads the computer baseline with backoff. The only place
 * that loads chats into the store.
 */
export function createChatSession(options: ChatSessionOptions): ChatSession {
  const { store, seqs } = options;
  const [snapshotFailed, setSnapshotFailed] = createSignal(false);
  let generation = 0;
  let refresh: () => void = () => {};
  // Which bot's desktop the owner holds, so leaving it hands the desktop back.
  let heldBotId: string | null = null;
  const computerStarts = new Map<string, Promise<void>>();

  const chat = createMemo<BotChat | null>(() => {
    const botId = options.selectedId();
    if (!botId) return null;
    const current = store.state.chats[botId];
    return current?.loaded ? current : null;
  });

  createEffect(() => {
    const current = chat();
    heldBotId = current?.control.holder === "owner" ? (untrack(options.selectedId) ?? null) : null;
  });

  const readComputer: ChatSession["readComputer"] = (botId, ask, live) => {
    const asked = seqs.of(botId);
    return ask().then(
      ({ status, control, egress }) => {
        if (!live()) return true;
        const fresh = freshAnswer(asked, seqs.of(botId), { status, control, egress });
        batch(() => {
          store.applyComputerStatus(botId, fresh.status, fresh.control);
          if (fresh.egress) store.applyEgress(botId, fresh.egress);
        });
        return true;
      },
      () => false,
    );
  };

  const applyHandoff: ChatSession["applyHandoff"] =
    (botId, asked, surface = "own") =>
    ({ control }) => {
      if (asked !== generation) return;
      if (surface === "local") store.applyLocalComputer(botId, { control });
      else store.applyComputerStatus(botId, undefined, control);
    };

  const refreshLocal = (botId: string) => {
    const asked = generation;
    return rpc.computer.status({ botId, surface: "local" }).then(
      ({ status, control, grant }) => {
        if (asked !== generation) return;
        store.applyLocalComputer(botId, { status, control, grant });
      },
      () => {},
    );
  };

  const returnHeldControl = () => {
    const botId = heldBotId;
    if (!botId) return;
    if (untrack(() => store.state.chats[botId]?.control.signIn)) return;
    // Returning to an app request is not the owner's decision to resume checking access.
    // Its validated Continue response performs the handoff on the server.
    const awaitingApp = untrack(() => {
      const last = lastSpoken(store.state.chats[botId]?.messages ?? []);
      return (
        last?.role === "bot" && last.blocks.some((block) => block.kind === "app" && !block.response)
      );
    });
    if (awaitingApp) return;
    heldBotId = null;
    void rpc.computer
      .returnControl({ botId })
      .then(applyHandoff(botId, generation))
      .catch(() => {});
  };

  const startComputer = (botId: string): Promise<void> => {
    const pending = computerStarts.get(botId);
    if (pending) return pending;
    const asked = generation;
    const request = (async () => {
      let refusal: unknown = null;
      const started = await readComputer(
        botId,
        () =>
          rpc.computer.start({ botId }).catch((error: unknown) => {
            refusal = error;
            throw error;
          }),
        () => asked === generation,
      );
      if (subscriptionRefusal(refusal)) options.onRefused();
      if (!started) throw refusal ?? new Error("Computer start failed");
    })().finally(() => computerStarts.delete(botId));
    computerStarts.set(botId, request);
    return request;
  };

  // Exactly one open chat: its requests die with the selection.
  createEffect(
    on([options.selectedId, options.attempt], ([botId]) => {
      if (!botId) return;
      const controller = new AbortController();
      const { signal } = controller;
      const live = () => !signal.aborted;
      generation += 1;
      setSnapshotFailed(false);
      void (async () => {
        const snapshot = await rpc.chat
          .get({ botId, questions: true, marketingCards: true, appRequests: true })
          .catch(() => null);
        if (!snapshot) {
          // A cached chat stays readable; only a chat never loaded here is unusable.
          if (live() && !store.state.chats[botId]?.loaded) setSnapshotFailed(true);
          return;
        }
        // The snapshot is the truth for its bot whether or not it is still open.
        store.loadChat(botId, snapshot);
        if (!live()) return;
        options.onSnapshot?.(botId, snapshot);
        const readStatus = () => readComputer(botId, () => rpc.computer.status({ botId }), live);
        refresh = () => void readStatus();
        // The baseline is read after the snapshot's cursor, so the stream
        // replays every transition it could have missed. A failed read would
        // leave the computer unknown, so it backs off and asks again.
        for (let attempt = 0; ; attempt += 1) {
          const waitMs = computerStatusDelay(attempt);
          if (waitMs > 0 && !(await delay(waitMs, signal))) return;
          if (!live() || (await readStatus())) return;
        }
      })();
      onCleanup(() => {
        generation += 1;
        refresh = () => {};
        controller.abort();
        returnHeldControl();
      });
    }),
  );

  return {
    chat,
    snapshotFailed,
    generation: () => generation,
    readComputer,
    refreshComputer: () => refresh(),
    refreshLocal,
    applyHandoff,
    returnHeldControl,
    startComputer,
    resnapshot() {
      const botId = untrack(options.selectedId);
      if (!botId) return;
      rpc.chat.get({ botId, questions: true, marketingCards: true, appRequests: true }).then(
        (snapshot) => store.loadChat(botId, snapshot),
        () => {},
      );
    },
  };
}

export type BootPollOptions = {
  /** The selected bot's computer is starting. */
  booting: Accessor<boolean>;
  selectedId: Accessor<string | undefined>;
  read: (botId: string, live: () => boolean) => Promise<boolean>;
};

/**
 * A boot's events can stop without an end (the API restarted mid-boot), so
 * while one shows on a visible tab, its status is re-read on a slow tick.
 */
export function createBootPoll(options: BootPollOptions): void {
  createEffect(() => {
    if (!options.booting()) return;
    const botId = options.selectedId();
    if (!botId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | undefined;
    const schedule = () => {
      if (cancelled || inFlight || timer !== undefined || document.hidden) return;
      timer = window.setTimeout(check, COMPUTER_BOOT_POLL_MS);
    };
    const check = () => {
      timer = undefined;
      inFlight = true;
      void options
        .read(botId, () => !cancelled)
        .finally(() => {
          inFlight = false;
          schedule();
        });
    };
    const onVisibility = () => {
      if (!document.hidden) schedule();
      else if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });
}

export type LocalPollOptions = {
  /** The owner's machine is shown in the visible computer pane. */
  enabled: Accessor<boolean>;
  selectedId: Accessor<string | undefined>;
  refresh: (botId: string) => Promise<void>;
};

/** The host emits no status of its own, so poll reachability while it is shown. */
export function createLocalPoll(options: LocalPollOptions): void {
  createEffect(() => {
    if (!options.enabled()) return;
    const botId = options.selectedId();
    if (!botId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (cancelled || inFlight || timer !== undefined || document.hidden) return;
      timer = setTimeout(check, LOCAL_POLL_MS);
    };
    const check = () => {
      timer = undefined;
      if (cancelled || document.hidden) return;
      inFlight = true;
      void options.refresh(botId).finally(() => {
        inFlight = false;
        schedule();
      });
    };
    const onVisibility = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!document.hidden && !inFlight) check();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });
}
