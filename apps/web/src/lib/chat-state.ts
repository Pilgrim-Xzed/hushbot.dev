import type {
  BootProgress,
  BotEvent,
  ComputerControl,
  ComputerState,
  ComputerStatus,
  EgressState,
  LiveRun,
  LocalGrantState,
  Message,
  Run,
  RunStatus,
} from "@hush/contracts";
import { BOT_CONTROL, RUN_ACTIVE_STATUSES } from "@hush/contracts";

/**
 * Pure helpers for the computer side of a bot's chat: the bot's own desktop
 * (state, boot steps, control, pointer) and the owner's machine. Each returns
 * its input unchanged when nothing changed, so the store writes nothing and a
 * poll re-renders nothing. The workspace store applies them per bot.
 */

/** The owner's own machine rests with the owner, the inverse of the sandbox. */
export const OWNER_CONTROL: ComputerControl = { holder: "owner", request: null };

export type ComputerActionKind = Extract<BotEvent, { type: "computer.action" }>["kind"];

/** Where the bot last pointed on its desktop; `seq` distinguishes repeated clicks at one spot. */
export type ComputerPointer = { x: number; y: number; kind: ComputerActionKind; seq: number };

/**
 * The owner's own machine ("your computer"), additive to the bot's sandboxed
 * computer. Its grant is the consent to use it at all; `computer` is the
 * daemon's reachability once granted. It has no boot progress.
 */
export type LocalSurfaceState = {
  computer: ComputerState | null;
  control: ComputerControl;
  pointer: ComputerPointer | null;
  grant: LocalGrantState | null;
};

/** The computer fields of a chat; `BotChat` carries them next to the conversation. */
export type ComputerSurfaces = {
  /** Null until a status answer or event reports the computer. */
  computer: ComputerState | null;
  /** The boot's reported steps; only ever set while the computer is starting. */
  progress: BootProgress | null;
  control: ComputerControl;
  pointer: ComputerPointer | null;
  /** The owner's own machine, resolved independently of the bot's computer type. */
  local: LocalSurfaceState;
  /** Whether the bot's browser goes through its owner's Mac; null until reported. */
  egress: EgressState | null;
};

/**
 * The run side of a chat that decides whether the bot is busy: the run the
 * status follows, the reply in flight, and the runs of messages sent while
 * the bot worked, waiting their turn (absent where only `run` is known).
 */
export type RunActivity = { run: Run | null; live: LiveRun | null; queued?: readonly Run[] };

export function initialComputerSurfaces(): ComputerSurfaces {
  return {
    computer: null,
    progress: null,
    control: BOT_CONTROL,
    pointer: null,
    local: { computer: null, control: OWNER_CONTROL, pointer: null, grant: null },
    egress: null,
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

function sameControl(a: ComputerControl, b: ComputerControl): boolean {
  return a.holder === b.holder && a.request?.reason === b.request?.reason;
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
export function applyComputerStatus<S extends ComputerSurfaces>(
  state: S,
  status: ComputerStatus | undefined,
  control?: ComputerControl,
): S {
  const computer = status?.state ?? state.computer;
  const progress =
    computer !== "starting"
      ? null
      : startingProgress(state.computer === "starting" ? state.progress : null, status?.progress);
  const unchangedControl = !control || sameControl(control, state.control);
  if (state.computer === computer && sameProgress(state.progress, progress) && unchangedControl) {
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
export function applyLocalComputer<S extends ComputerSurfaces>(
  state: S,
  patch: { status?: ComputerStatus; control?: ComputerControl; grant?: LocalGrantState | null },
): S {
  const prev = state.local;
  const computer = patch.status?.state ?? prev.computer;
  const control = patch.control ?? prev.control;
  const grant = patch.grant !== undefined ? patch.grant : prev.grant;
  const sameGrant =
    grant?.connected === prev.grant?.connected && grant?.since === prev.grant?.since;
  if (prev.computer === computer && sameControl(control, prev.control) && sameGrant) return state;
  return { ...state, local: { ...prev, computer, control, grant } };
}

/** Merge a "Through your Mac" state from a status answer, a toggle or an event. */
export function applyEgress<S extends ComputerSurfaces>(state: S, egress: EgressState): S {
  const prev = state.egress;
  if (prev?.on === egress.on && prev.since === egress.since) return state;
  return { ...state, egress };
}

/**
 * The computer events, and the end of a run, which lifts the bot's pointer off
 * both desktops. Every other event leaves the computer state as it is. Cursor
 * checks happen before this: a stale event never reaches it.
 */
export function reduceComputerEvent<S extends ComputerSurfaces>(state: S, event: BotEvent): S {
  switch (event.type) {
    case "run.completed":
    case "run.failed":
    case "run.cancelled": {
      if (state.pointer === null && state.local.pointer === null) return state;
      return { ...state, pointer: null, local: { ...state.local, pointer: null } };
    }
    case "computer.status": {
      const { status } = event;
      if (event.surface === "local") {
        if (state.local.computer === status.state) return state;
        return { ...state, local: { ...state.local, computer: status.state } };
      }
      // A boot rejoined after a server restart announces "starting" again
      // without steps; the steps already known stay until new ones arrive.
      const progress =
        status.state !== "starting"
          ? null
          : (status.progress ?? (state.computer === "starting" ? state.progress : null));
      return { ...state, computer: status.state, progress };
    }
    case "computer.control":
      return event.surface === "local"
        ? { ...state, local: { ...state.local, control: event.control } }
        : { ...state, control: event.control };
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
          ? state
          : { ...state, local: { ...state.local, pointer } };
      }
      if (hasPoint) {
        return { ...state, pointer: { x: event.x as number, y: event.y as number, kind, seq } };
      }
      // Keys and typing happen where the cursor already is; without one there is nothing to show.
      return state.pointer ? { ...state, pointer: { ...state.pointer, kind, seq } } : state;
    }
    case "computer.egress":
      return applyEgress(state, event.egress);
    default:
      return state;
  }
}

const ACTIVE_STATUSES: readonly RunStatus[] = RUN_ACTIVE_STATUSES;

/** Busy while a reply streams, the latest run has not settled, or a message waits its turn. */
export function isRunActive(chat: RunActivity): boolean {
  return (
    chat.live !== null ||
    (chat.run !== null && ACTIVE_STATUSES.includes(chat.run.status)) ||
    (chat.queued?.length ?? 0) > 0
  );
}

/**
 * The run whose reply the chat shows as under way: the one streaming, else
 * the one the status follows while it is active, else the first waiting its
 * turn. Undefined for an idle bot.
 */
export function activeRunId(chat: RunActivity): string | undefined {
  if (chat.live) return chat.live.runId;
  if (chat.run && ACTIVE_STATUSES.includes(chat.run.status)) return chat.run.id;
  return chat.queued?.[0]?.id;
}

export function hasConversation(chat: RunActivity & { messages: readonly Message[] }): boolean {
  return chat.messages.length > 0 || isRunActive(chat);
}
