import type {
  AppContract,
  Bot,
  BotEvent,
  ComputerControl,
  ComputerStatus,
  EgressState,
  LiveEvent,
  LiveRun,
  LocalGrantState,
  Message,
  MessageBlock,
  Run,
  RunStatus,
  StreamFrame,
} from "@hush/contracts";
import { RUN_ACTIVE_STATUSES } from "@hush/contracts";
import type { InferContractRouterOutputs } from "@orpc/contract";
import { batch } from "solid-js";
import type { Store } from "solid-js/store";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import type { ComputerSurfaces } from "./chat-state";
import {
  applyComputerStatus,
  applyEgress,
  applyLocalComputer,
  initialComputerSurfaces,
  reduceComputerEvent,
} from "./chat-state";

/** What `chat.get` answers: the snapshot `loadChat` merges. */
export type ChatGetOutput = InferContractRouterOutputs<AppContract>["chat"]["get"];

/**
 * One bot's conversation as the client knows it. Every write into it is keyed
 * by bot, message and block id, so bots sharing the account stream never mix.
 */
export type BotChat = ComputerSurfaces & {
  /** `chat.get` applied. */
  loaded: boolean;
  /** Highest durable seq applied for this bot; events at or below it are replays. */
  cursor: number;
  /** Ascending seq; upserted by id with identity preserved for untouched entries. */
  messages: Message[];
  /** The latest run known. */
  run: Run | null;
  /** The running reply; its message supersedes the same id in `messages` while it runs. */
  live: LiveRun | null;
  /** The model call is being retried; live only, cleared when the run settles. */
  retry: { attempt: number; nextAt: string } | null;
};

export type WorkspaceState = {
  bots: Record<string, Bot>;
  chats: Record<string, BotChat>;
  /** The account stream delivered its `connected` frame and has not dropped since. */
  connected: boolean;
};

export type WorkspaceStore = {
  state: Store<WorkspaceState>;
  /** Apply a flushed batch of stream frames in one Solid `batch()`. */
  apply(frames: readonly StreamFrame[]): void;
  /** Replace the known bots, reconciled by id so unchanged bots keep their identity. */
  setBots(bots: readonly Bot[]): void;
  /**
   * Merge a `chat.get` snapshot with what the stream applied meanwhile (rules
   * below). Flush the ingest first: the cursor jumps to the snapshot's, and
   * durable computer events still queued below it would then be dropped as
   * replays although the snapshot does not carry them.
   */
  loadChat(botId: string, snapshot: ChatGetOutput): void;
  /** Forget a bot's chat entirely; the next event or load starts it afresh. */
  evict(botId: string): void;
  /**
   * The stream dropped (or came back). The `connected` frame sets it too, but
   * only when its batch flushes; call this from the connection's `onConnected`
   * and `onDisconnected` so the flag never lags or contradicts the loop.
   */
  setConnected(connected: boolean): void;
  /** Merge a `computer.status` answer for the bot's own desktop. */
  applyComputerStatus(
    botId: string,
    status: ComputerStatus | undefined,
    control?: ComputerControl,
  ): void;
  /** Merge a `computer.status` answer for the owner's own machine. */
  applyLocalComputer(
    botId: string,
    patch: { status?: ComputerStatus; control?: ComputerControl; grant?: LocalGrantState | null },
  ): void;
  /** Merge whether the bot's browser goes through its owner's Mac. */
  applyEgress(botId: string, egress: EgressState): void;
};

const ACTIVE_STATUSES: readonly RunStatus[] = RUN_ACTIVE_STATUSES;

export function emptyBotChat(): BotChat {
  return {
    loaded: false,
    cursor: 0,
    messages: [],
    run: null,
    live: null,
    retry: null,
    ...initialComputerSurfaces(),
  };
}

/** Binary search by seq over an ascending list; `index` is the insertion point when not found. */
function searchSeq(messages: readonly Message[], seq: number): { found: boolean; index: number } {
  let low = 0;
  let high = messages.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const at = (messages[mid] as Message).seq;
    if (at === seq) return { found: true, index: mid };
    if (at < seq) low = mid + 1;
    else high = mid - 1;
  }
  return { found: false, index: low };
}

/** Legacy `steps` blocks carry no id and are never addressed live. */
function blockId(block: MessageBlock): string | undefined {
  return block.kind === "steps" ? undefined : block.id;
}

function textLength(live: LiveRun): number {
  let length = 0;
  for (const block of live.message.blocks) if (block.kind === "text") length += block.text.length;
  return length;
}

function terminalStatus(type: "run.completed" | "run.failed" | "run.cancelled"): RunStatus {
  return type === "run.completed" ? "done" : type === "run.failed" ? "failed" : "cancelled";
}

/**
 * A fetched `live` never overwrites a newer streamed one. A fetched reply for a
 * run `run` (the one chosen for the chat) says has settled is stale whatever
 * the stream holds: `chat.get` reads the cursor after the terminal event but
 * the live reply before the executor forgets it, and the cursor jump makes
 * that terminal event a replay the store will never see again. Otherwise:
 * same run, keep the longer text (the prefix rule); different runs, the newer
 * source wins.
 */
function mergeLive(
  current: LiveRun | null,
  fetched: LiveRun | null,
  streamAhead: boolean,
  run: Run | null,
): LiveRun | null {
  if (!fetched) return streamAhead ? current : null;
  if (run !== null && run.id === fetched.runId && !ACTIVE_STATUSES.includes(run.status)) {
    return null;
  }
  if (streamAhead && run !== null && run.id !== fetched.runId) return current;
  if (current && current.runId === fetched.runId) {
    return textLength(current) >= textLength(fetched) ? current : fetched;
  }
  if (current) return streamAhead ? current : fetched;
  return fetched;
}

/**
 * The account's bots and their chats as one Solid store. Readers subscribe to
 * the fields they render; writers go through the methods, which touch only the
 * bot, message or block an event names.
 */
export function createWorkspaceStore(): WorkspaceStore {
  const [state, setState] = createStore<WorkspaceState>({ bots: {}, chats: {}, connected: false });
  /**
   * The seq of the event that last wrote each message, by bot. A snapshot
   * taken before that event holds an older copy, which must not replace it.
   */
  const writtenAt = new Map<string, Map<string, number>>();

  /** Unknown bots get a chat record on their first event. */
  const ensure = (botId: string): BotChat => {
    const chat = state.chats[botId];
    if (chat) return chat;
    setState("chats", botId, emptyBotChat());
    return state.chats[botId] as BotChat;
  };

  const setRun = (
    botId: string,
    runId: string,
    status: RunStatus,
    error?: string,
    settled: Pick<Run, "steps" | "tokens" | "outcome" | "reason"> = {},
  ) => {
    const run = state.chats[botId]?.run;
    if (run && run.id === runId) {
      setState("chats", botId, "run", { status, error, ...settled });
      return;
    }
    // A new run starts clean: a path write would merge the previous run's outcome into it.
    setState(
      "chats",
      botId,
      "run",
      reconcile({ id: runId, status, error, ...settled, createdAt: new Date().toISOString() }),
    );
  };

  const upsertMessage = (botId: string, message: Message) => {
    const messages = (state.chats[botId] as BotChat).messages;
    const { found, index } = searchSeq(messages, message.seq);
    const at =
      found && (messages[index] as Message).id === message.id
        ? index
        : messages.findIndex((candidate) => candidate.id === message.id);
    if (at >= 0) {
      setState("chats", botId, "messages", at, reconcile(message));
      return;
    }
    setState(
      "chats",
      botId,
      "messages",
      produce((draft) => {
        draft.splice(index, 0, message);
      }),
    );
  };

  /**
   * Write only the computer fields a pure reducer changed, each replaced whole
   * through the chat record. A path write of an object (`setState(..., "control",
   * next.control)`) would merge into the object already there and mutate it in
   * place, and the initial control is the shared `BOT_CONTROL` constant.
   */
  const writeSurfaces = (botId: string, prev: ComputerSurfaces, next: ComputerSurfaces) => {
    if (next === prev) return;
    const patch: Partial<ComputerSurfaces> = {};
    if (next.computer !== prev.computer) patch.computer = next.computer;
    if (next.progress !== prev.progress) patch.progress = next.progress;
    if (next.control !== prev.control) patch.control = next.control;
    if (next.pointer !== prev.pointer) patch.pointer = next.pointer;
    if (next.local !== prev.local) patch.local = next.local;
    if (next.egress !== prev.egress) patch.egress = next.egress;
    setState("chats", botId, patch);
  };

  const surfacesOf = (botId: string): ComputerSurfaces => {
    const raw = unwrap(state.chats[botId] as BotChat);
    return {
      computer: raw.computer,
      progress: raw.progress,
      control: raw.control,
      pointer: raw.pointer,
      local: raw.local,
      egress: raw.egress,
    };
  };

  const applyEvent = (botId: string, event: BotEvent) => {
    const chat = ensure(botId);
    if (event.seq <= chat.cursor) return;
    setState("chats", botId, "cursor", event.seq);
    switch (event.type) {
      case "run.started":
        setRun(botId, event.runId, "running");
        // Whatever an older run left live is over; its terminal event already passed.
        if (chat.live !== null && chat.live.runId !== event.runId) {
          setState("chats", botId, "live", null);
          setState("chats", botId, "retry", null);
        }
        break;
      case "run.stopping":
        // The server marks only a running driver, so a chat that never heard its run start (it was
        // under way when this window loaded) takes it as running; otherwise only the run this chat
        // knows as still active. The time is this device's, as setRun dates an unknown run:
        // readers check only that it is set; a reload brings the server's.
        if (chat.run === null) setRun(botId, event.runId, "running");
        if (chat.run?.id === event.runId && ACTIVE_STATUSES.includes(chat.run.status)) {
          setState("chats", botId, "run", "stopRequestedAt", new Date().toISOString());
        }
        break;
      case "message.created":
      case "message.updated": {
        upsertMessage(botId, event.message);
        const written = writtenAt.get(botId) ?? new Map<string, number>();
        written.set(event.message.id, event.seq);
        writtenAt.set(botId, written);
        break;
      }
      case "run.completed":
      case "run.failed":
      case "run.cancelled":
        setRun(
          botId,
          event.runId,
          terminalStatus(event.type),
          event.type === "run.failed" ? event.error : undefined,
          {
            ...(event.steps === undefined ? {} : { steps: event.steps }),
            ...(event.tokens === undefined ? {} : { tokens: event.tokens }),
            ...(event.outcome === undefined ? {} : { outcome: event.outcome }),
            ...(event.reason === undefined ? {} : { reason: event.reason }),
          },
        );
        setState("chats", botId, "live", null);
        setState("chats", botId, "retry", null);
        break;
      default:
        break;
    }
    const prev = surfacesOf(botId);
    writeSurfaces(botId, prev, reduceComputerEvent(prev, event));
  };

  /**
   * The live copy of a block's message. Without one for this run it is seeded
   * from the durable shell `message.created` delivered; a block for a message
   * the client has never heard of is an orphan and is dropped.
   */
  const liveFor = (botId: string, runId: string, messageId: string): LiveRun | null => {
    const chat = ensure(botId);
    const live = chat.live;
    if (live && live.runId === runId && live.message.id === messageId) return live;
    const source = chat.messages.find((candidate) => candidate.id === messageId);
    if (!source) return null;
    setState("chats", botId, "live", { runId, message: structuredClone(unwrap(source)) });
    return (state.chats[botId] as BotChat).live;
  };

  const updateBlock = (botId: string, live: LiveRun, block: MessageBlock) => {
    const id = blockId(block);
    const index =
      id === undefined ? -1 : live.message.blocks.findIndex((item) => blockId(item) === id);
    if (index >= 0) {
      setState("chats", botId, "live", "message", "blocks", index, reconcile(block));
      return;
    }
    setState(
      "chats",
      botId,
      "live",
      "message",
      "blocks",
      produce((draft) => {
        draft.push(block);
      }),
    );
  };

  /**
   * A live frame is current only for the latest run the store knows, while it
   * is active. `run.started` is durable and precedes every live frame of its
   * run both in replay and on the tail, so a frame for any other run is older;
   * one for a settled run was queued while the run finalized and would
   * resurrect `live` with nothing left to clear it. An unknown run (no durable
   * event yet) is taken as is: the live copy is self-contained.
   */
  const isCurrent = (botId: string, runId: string): boolean => {
    const run = ensure(botId).run;
    return run === null || (run.id === runId && ACTIVE_STATUSES.includes(run.status));
  };

  const applyLive = (botId: string, event: LiveEvent) => {
    if (!isCurrent(botId, event.runId)) return;
    switch (event.type) {
      case "run.live":
        setState("chats", botId, "live", reconcile({ runId: event.runId, message: event.message }));
        break;
      case "block.updated": {
        const live = liveFor(botId, event.runId, event.messageId);
        if (live) updateBlock(botId, live, event.block);
        break;
      }
      case "block.delta":
        // An older server's text as it was written. A reply's words arrive
        // whole, in the block that closes; nothing shows before that.
        break;
      case "run.retry":
        setState("chats", botId, "retry", { attempt: event.attempt, nextAt: event.nextAt });
        break;
    }
  };

  const applyFrame = (frame: StreamFrame) => {
    switch (frame.kind) {
      case "connected":
        setState("connected", true);
        break;
      case "heartbeat":
        break;
      case "bot":
        setState("bots", frame.bot.id, reconcile(frame.bot));
        break;
      case "event":
        applyEvent(frame.botId, frame.event);
        break;
      case "live":
        applyLive(frame.botId, frame.event);
        break;
    }
  };

  return {
    state,
    apply(frames) {
      batch(() => {
        for (const frame of frames) applyFrame(frame);
      });
    },
    setBots(bots) {
      setState("bots", reconcile(Object.fromEntries(bots.map((bot) => [bot.id, bot]))));
    },
    loadChat(botId, snapshot) {
      batch(() => {
        ensure(botId);
        const chat = unwrap(state.chats[botId] as BotChat);
        const streamAhead = chat.cursor > snapshot.cursor;
        // Fetched messages replace their ids, unless the stream wrote one after
        // the snapshot's cursor (an answer recorded, a reply settled): that copy
        // is the newer one. What the stream added past the snapshot's last
        // message stays; anything older it did not return is gone.
        const written = writtenAt.get(botId);
        const held = new Map(chat.messages.map((message) => [message.id, message]));
        const fetched = new Set(snapshot.messages.map((message) => message.id));
        const top = snapshot.messages.reduce((max, message) => Math.max(max, message.seq), 0);
        const kept = chat.messages.filter(
          (message) => message.seq > top && !fetched.has(message.id),
        );
        const current = snapshot.messages.map((message) => {
          const newer = held.get(message.id);
          return newer && (written?.get(message.id) ?? 0) > snapshot.cursor ? newer : message;
        });
        const messages = [...current, ...kept].sort((a, b) => a.seq - b.seq);
        const run = streamAhead && chat.run ? chat.run : snapshot.run;
        setState("chats", botId, "messages", reconcile(messages));
        setState("chats", botId, "run", reconcile(run));
        setState(
          "chats",
          botId,
          "live",
          reconcile(mergeLive(chat.live, snapshot.live, streamAhead, run)),
        );
        setState("chats", botId, "cursor", Math.max(chat.cursor, snapshot.cursor));
        setState("chats", botId, "loaded", true);
      });
    },
    evict(botId) {
      writtenAt.delete(botId);
      setState(
        "chats",
        produce((draft) => {
          delete draft[botId];
        }),
      );
    },
    setConnected(connected) {
      setState("connected", connected);
    },
    applyComputerStatus(botId, status, control) {
      ensure(botId);
      const prev = surfacesOf(botId);
      writeSurfaces(botId, prev, applyComputerStatus(prev, status, control));
    },
    applyLocalComputer(botId, patch) {
      ensure(botId);
      const prev = surfacesOf(botId);
      writeSurfaces(botId, prev, applyLocalComputer(prev, patch));
    },
    applyEgress(botId, egress) {
      ensure(botId);
      const prev = surfacesOf(botId);
      writeSurfaces(botId, prev, applyEgress(prev, egress));
    },
  };
}
