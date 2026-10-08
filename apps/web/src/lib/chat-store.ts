import type {
  BootProgress,
  BotEvent,
  ComputerControl,
  ComputerState,
  ComputerStatus,
  LocalGrantState,
  Message,
  Run,
  RunStatus,
} from "@hush/contracts";
import { BOT_CONTROL, RUN_ACTIVE_STATUSES, toolLabel } from "@hush/contracts";

/** The owner's own machine rests with the owner, the inverse of the sandbox. */
export const OWNER_CONTROL: ComputerControl = { holder: "owner", request: null };

export type LiveStep = {
  label: string;
  count: number;
  callId?: string;
  /** Retained live for matching older events without a call ID. Never rendered as arguments. */
  name?: string;
  status?: "running" | "complete" | "error" | "stopped";
  durationMs?: number;
};

export type ComputerActionKind = Extract<BotEvent, { type: "computer.action" }>["kind"];

/** Where the bot last pointed on its desktop; `seq` distinguishes repeated clicks at one spot. */
export type ComputerPointer = { x: number; y: number; kind: ComputerActionKind; seq: number };

export type ChatSnapshot = {
  messages: Message[];
  cursor: number;
  run: Run | null;
};

/**
 * The owner's own machine ("your computer"), additive to the bot's sandboxed
 * computer above. Its grant is the consent to use it at all; `computer` is the
 * daemon's reachability once granted. It has no boot progress.
 */
export type LocalSurfaceState = {
  computer: ComputerState | null;
  control: ComputerControl;
  pointer: ComputerPointer | null;
  grant: LocalGrantState | null;
};

export type ChatState = {
  messages: Message[];
  liveText: string;
  liveRunId: string | null;
  liveSteps: LiveStep[];
  run: Run | null;
  /** Null until a status answer or event reports the computer. */
  computer: ComputerState | null;
  /** The boot's reported steps; only ever set while the computer is starting. */
  progress: BootProgress | null;
  control: ComputerControl;
  pointer: ComputerPointer | null;
  /** The owner's own machine, resolved independently of the bot's computer type. */
  local: LocalSurfaceState;
  cursor: number;
};

export function initialChatState(snapshot: ChatSnapshot): ChatState {
  return {
    messages: snapshot.messages,
    liveText: "",
    liveRunId: null,
    liveSteps: [],
    run: snapshot.run,
    computer: null,
    progress: null,
    control: BOT_CONTROL,
    pointer: null,
    local: { computer: null, control: OWNER_CONTROL, pointer: null, grant: null },
    cursor: snapshot.cursor,
  };
}

/** A repeated answer keeps the known object, so a poll re-renders nothing. */
function sameProgress(a: BootProgress | null, b: BootProgress | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.active === b.active &&
    a.startedAt === b.startedAt &&
    a.stepStartedAt === b.stepStartedAt &&
    a.steps.length === b.steps.length &&
    a.steps.every((step, index) => {
      const other = b.steps[index];
      return (
        other !== undefined &&
        step.id === other.id &&
        step.weight === other.weight &&
        step.expectedMs === other.expectedMs
      );
    })
  );
}

/**
 * The steps to show for a computer still starting: an answer without steps,
 * or one a step-change event already overtook (same boot, earlier step), keeps
 * the steps already known.
 */
function startingProgress(
  known: BootProgress | null,
  incoming: BootProgress | undefined,
): BootProgress | null {
  if (!incoming) return known;
  if (known && known.startedAt === incoming.startedAt && incoming.active < known.active) {
    return known;
  }
  return incoming;
}

/**
 * Merge a status call's answer; `undefined` keeps the computer as it is and
 * merges only the control. An answer that is still starting but carries no
 * steps keeps the ones already known: events bring a new boot's steps.
 */
export function applyComputerStatus(
  state: ChatState,
  status: ComputerStatus | undefined,
  control?: ComputerControl,
): ChatState {
  const computer = status?.state ?? state.computer;
  const progress =
    computer !== "starting"
      ? null
      : startingProgress(state.computer === "starting" ? state.progress : null, status?.progress);
  const sameControl =
    !control ||
    (control.holder === state.control.holder &&
      control.request?.reason === state.control.request?.reason);
  if (state.computer === computer && sameProgress(state.progress, progress) && sameControl) {
    return state;
  }
  return {
    ...state,
    computer,
    progress: sameProgress(state.progress, progress) ? state.progress : progress,
    control: control ?? state.control,
  };
}

/**
 * Merge a local ("your computer") status answer into its own sub-state. A field
 * left undefined is kept; `grant: null` explicitly clears the grant (revoked).
 */
export function applyLocalComputer(
  state: ChatState,
  patch: { status?: ComputerStatus; control?: ComputerControl; grant?: LocalGrantState | null },
): ChatState {
  const prev = state.local;
  const computer = patch.status?.state ?? prev.computer;
  const control = patch.control ?? prev.control;
  const grant = patch.grant !== undefined ? patch.grant : prev.grant;
  const sameControl =
    control.holder === prev.control.holder &&
    control.request?.reason === prev.control.request?.reason;
  const sameGrant =
    grant?.connected === prev.grant?.connected && grant?.since === prev.grant?.since;
  if (prev.computer === computer && sameControl && sameGrant) return state;
  return { ...state, local: { ...prev, computer, control, grant } };
}

const ACTIVE_STATUSES: readonly RunStatus[] = RUN_ACTIVE_STATUSES;

export function isRunActive(state: ChatState): boolean {
  return (
    state.liveRunId !== null || (state.run !== null && ACTIVE_STATUSES.includes(state.run.status))
  );
}

export function hasConversation(state: ChatState): boolean {
  return state.messages.length > 0 || isRunActive(state);
}

export function reduceChatEvent(state: ChatState, event: BotEvent): ChatState {
  // Heartbeats only prove the stream is alive; they carry no state and no cursor.
  if (event.type === "heartbeat") return state;
  if (event.seq <= state.cursor) return state;
  const cursor = event.seq;
  switch (event.type) {
    case "run.started": {
      const run: Run =
        state.run?.id === event.runId
          ? { ...state.run, status: "running", error: undefined }
          : { id: event.runId, status: "running", createdAt: new Date().toISOString() };
      return { ...state, cursor, run, liveRunId: event.runId, liveText: "", liveSteps: [] };
    }
    case "progress": {
      if (state.liveRunId === event.runId) {
        return { ...state, cursor, liveText: state.liveText + event.delta };
      }
      return { ...state, cursor, liveRunId: event.runId, liveText: event.delta, liveSteps: [] };
    }
    case "tool.called": {
      const sameRun = state.liveRunId === event.runId;
      const steps = sameRun ? state.liveSteps : [];
      // Identified calls remain separate, even when several tools share a name.
      if (event.callId && steps.some((step) => step.callId === event.callId))
        return { ...state, cursor };
      return {
        ...state,
        cursor,
        liveRunId: event.runId,
        liveText: sameRun ? state.liveText : "",
        liveSteps: [
          ...steps,
          {
            callId: event.callId ?? `${event.runId}:${event.seq}`,
            name: event.name,
            label: toolLabel(event.name),
            count: 1,
            status: "running",
          },
        ],
      };
    }
    case "tool.completed": {
      const sameRun = state.liveRunId === event.runId;
      const steps = sameRun ? state.liveSteps : [];
      const label = toolLabel(event.name);
      const index = steps.findIndex((step) =>
        event.callId
          ? step.callId === event.callId
          : step.status === "running" &&
            (step.name === event.name || (!step.name && step.label === label)),
      );
      const result: LiveStep = {
        ...(steps[index] ?? {
          callId: event.callId ?? `${event.runId}:${event.seq}`,
          label,
          count: 1,
        }),
        name: event.name,
        status: event.outcome === "ok" ? "complete" : "error",
        durationMs: event.durationMs,
      };
      return {
        ...state,
        cursor,
        liveRunId: event.runId,
        liveText: sameRun ? state.liveText : "",
        liveSteps:
          index >= 0 ? steps.map((step, at) => (at === index ? result : step)) : [...steps, result],
      };
    }
    case "message.created": {
      const { message } = event;
      const known = state.messages.some((candidate) => candidate.id === message.id);
      const messages = known
        ? state.messages.map((candidate) => (candidate.id === message.id ? message : candidate))
        : [...state.messages, message];
      // The stored bot message supersedes the stream it was built from.
      const closesLive = message.role === "bot" && message.runId === state.liveRunId;
      return closesLive
        ? { ...state, cursor, messages, liveText: "", liveRunId: null, liveSteps: [] }
        : { ...state, cursor, messages };
    }
    case "run.completed":
    case "run.failed":
    case "run.cancelled": {
      const status: RunStatus =
        event.type === "run.completed"
          ? "done"
          : event.type === "run.failed"
            ? "failed"
            : "cancelled";
      const base: Run =
        state.run?.id === event.runId
          ? state.run
          : { id: event.runId, status, createdAt: new Date().toISOString() };
      const run: Run = {
        ...base,
        status,
        error: event.type === "run.failed" ? event.error : undefined,
      };
      return {
        ...state,
        cursor,
        run,
        liveText: "",
        liveRunId: null,
        liveSteps: state.liveSteps.map((step) =>
          step.status === "running" ? { ...step, status: "stopped" } : step,
        ),
        pointer: null,
        local: { ...state.local, pointer: null },
      };
    }
    case "computer.status": {
      const { status } = event;
      if (event.surface === "local") {
        return { ...state, cursor, local: { ...state.local, computer: status.state } };
      }
      // A boot rejoined after a server restart announces "starting" again
      // without steps; the steps already known stay until new ones arrive.
      const progress =
        status.state !== "starting"
          ? null
          : (status.progress ?? (state.computer === "starting" ? state.progress : null));
      return { ...state, cursor, computer: status.state, progress };
    }
    case "computer.control":
      return event.surface === "local"
        ? { ...state, cursor, local: { ...state.local, control: event.control } }
        : { ...state, cursor, control: event.control };
    case "computer.action": {
      const { kind, seq } = event;
      const hasPoint = event.x !== undefined && event.y !== undefined;
      if (event.surface === "local") {
        const pointer = hasPoint
          ? { x: event.x as number, y: event.y as number, kind, seq }
          : state.local.pointer
            ? { ...state.local.pointer, kind, seq }
            : null;
        return pointer === state.local.pointer
          ? { ...state, cursor }
          : { ...state, cursor, local: { ...state.local, pointer } };
      }
      if (hasPoint) {
        return {
          ...state,
          cursor,
          pointer: { x: event.x as number, y: event.y as number, kind, seq },
        };
      }
      // Keys and typing happen where the cursor already is; without one there is nothing to show.
      return state.pointer
        ? { ...state, cursor, pointer: { ...state.pointer, kind, seq } }
        : { ...state, cursor };
    }
    // The bot changed a space: an open Spaces view refetches; the chat only moves on.
    case "space.changed":
      return { ...state, cursor };
  }
}
