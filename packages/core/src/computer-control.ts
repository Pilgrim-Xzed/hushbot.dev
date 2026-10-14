import type {
  ComputerSignInState,
  ComputerSurface,
  ComputerControl as ControlState,
} from "@hush/contracts";
import { BOT_CONTROL, COMPUTER_SURFACE_DEFAULT } from "@hush/contracts";
import type { BotEvents } from "./events.js";

/** An owner who stops using the desktop gets it handed back to the bot. */
export const OWNER_IDLE_RETURN_MS = 10 * 60_000;
/** How long a bot waits for its owner to answer a request before giving up. */
export const HANDOFF_TIMEOUT_MS = 10 * 60_000;

export type HandoffOutcome = "returned" | "timeout" | "aborted";

/**
 * The holder a surface rests at. The bot drives its own sandboxed computer by
 * default; the owner's own machine ("local") rests with the owner, so a bot
 * only drives it after an explicit, in-session hand-off.
 */
const DEFAULT_HOLDER: Record<ComputerSurface, ControlState["holder"]> = {
  own: "bot",
  local: "owner",
};

/** The non-resting holder whose idle returns the surface to its default. */
function activeHolder(surface: ComputerSurface): ControlState["holder"] {
  return DEFAULT_HOLDER[surface] === "bot" ? "owner" : "bot";
}

/**
 * Who holds each bot's desktop, per surface, kept in the API process like the
 * bot locks. For the sandbox the bot rests in control and the owner takes over
 * explicitly; for the owner's own machine it is inverted — the owner rests in
 * control and hands the bot the desktop. While the owner holds a surface the
 * bot's tools on it stop and the bot sees nothing — what the owner types stays
 * between them and the screen. Every transition is announced on the bot's
 * event stream, tagged with its surface. `surface` defaults to "own" so every
 * existing caller is unchanged.
 */
export interface ComputerControl {
  snapshot(botId: string, surface?: ComputerSurface): ControlState;
  /** Bumped whenever the bot loses a surface: a bot that observed must look again. */
  generation(botId: string, surface?: ComputerSurface): number;
  takeOver(botId: string, surface?: ComputerSurface): Promise<ControlState>;
  returnControl(botId: string, surface?: ComputerSurface): Promise<ControlState>;
  /**
   * Mirrors the durable owner hold; no idle timeout or generic hand-back may
   * release it. The notice rides the own surface only: a reminder that the
   * owner has been away.
   */
  protectSignIn(botId: string, signIn: ComputerSignInState, notice?: "sign-in-idle"): Promise<void>;
  /**
   * Called only after the durable exact-id hold was removed: explicitly, or
   * by the idle sweep, which says so on the own surface.
   */
  releaseSignIn(botId: string, signInId: string, notice?: "sign-in-ended"): Promise<void>;
  /** The active holder is using the surface; postpones the idle hand-back. */
  touch(botId: string, surface?: ComputerSurface): void;
  /**
   * Resolves once the bot holds the desktop (at once when it already does);
   * rejects when the signal aborts first.
   */
  waitForBot(botId: string, signal: AbortSignal, surface?: ComputerSurface): Promise<void>;
  /**
   * The bot asks its owner to step in. Resolves "returned" once the owner has
   * taken over and handed the desktop back, "timeout" when nobody came.
   */
  requestOwner(
    botId: string,
    reason: string,
    signal: AbortSignal,
    surface?: ComputerSurface,
    /** Set when a human check stands on the screen: the owner sees it as the site's ask. */
    kind?: "human-check",
  ): Promise<HandoffOutcome>;
  /**
   * The surface is authoritatively gone (sandbox off, or local grant revoked):
   * it returns to its resting holder, a revoked hold or withdrawn request is
   * announced, and waiters settle.
   */
  reset(botId: string, surface?: ComputerSurface): Promise<void>;
}

export interface ComputerControlOptions {
  events: BotEvents;
  idleReturnMs?: number;
  handoffTimeoutMs?: number;
}

interface ControlRecord {
  botId: string;
  surface: ComputerSurface;
  holder: ControlState["holder"];
  request: ControlState["request"];
  generation: number;
  signIn?: ComputerSignInState;
  announcedSignInId?: string;
  notice?: ControlState["notice"];
  /** The notice the last successful hold announcement carried; a failed one is retried. */
  announcedNotice?: ControlState["notice"];
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Woken on every transition; each waiter re-checks what it waits for. */
  waiters: Set<() => void>;
}

export function createComputerControl(options: ComputerControlOptions): ComputerControl {
  const idleReturnMs = options.idleReturnMs ?? OWNER_IDLE_RETURN_MS;
  const handoffTimeoutMs = options.handoffTimeoutMs ?? HANDOFF_TIMEOUT_MS;
  const records = new Map<string, ControlRecord>();

  const keyFor = (botId: string, surface: ComputerSurface): string => `${botId}\u0000${surface}`;

  const recordFor = (botId: string, surface: ComputerSurface): ControlRecord => {
    const key = keyFor(botId, surface);
    let record = records.get(key);
    if (!record) {
      const holder = DEFAULT_HOLDER[surface];
      record = {
        botId,
        surface,
        holder,
        request: surface === "own" ? BOT_CONTROL.request : null,
        generation: 0,
        idleTimer: undefined,
        waiters: new Set(),
      };
      records.set(key, record);
    }
    return record;
  };

  const snapshot = (record: ControlRecord): ControlState => ({
    ...(record.signIn ? { signIn: { ...record.signIn } } : {}),
    holder: record.holder,
    request: record.request ? { ...record.request } : null,
    ...(record.notice ? { notice: record.notice } : {}),
  });

  const wake = (record: ControlRecord): void => {
    for (const waiter of [...record.waiters]) waiter();
  };

  const clearIdle = (record: ControlRecord): void => {
    if (record.idleTimer !== undefined) {
      clearTimeout(record.idleTimer);
      record.idleTimer = undefined;
    }
  };

  /** Move the holder, bumping generation whenever the bot loses the desktop. */
  const setHolder = (record: ControlRecord, holder: ControlState["holder"]): void => {
    if (record.holder === "bot" && holder === "owner") record.generation += 1;
    record.holder = holder;
  };

  const announce = async (botId: string, record: ControlRecord): Promise<ControlState> => {
    const control = snapshot(record);
    const { surface } = record;
    await options.events.append(botId, (seq) => ({
      type: "computer.control",
      seq,
      surface,
      control,
    }));
    return control;
  };

  /** Waits for `done()` to become true; rejects on abort. */
  const until = (record: ControlRecord, done: () => boolean, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (done()) return resolve();
      if (signal.aborted) return reject(signal.reason ?? new Error("aborted"));
      const settle = (ok: boolean) => {
        record.waiters.delete(check);
        signal.removeEventListener("abort", onAbort);
        if (ok) resolve();
        else reject(signal.reason ?? new Error("aborted"));
      };
      const check = () => {
        if (done()) settle(true);
      };
      const onAbort = () => settle(false);
      record.waiters.add(check);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const armIdle = (botId: string, record: ControlRecord): void => {
    clearIdle(record);
    if (record.signIn) return;
    record.idleTimer = setTimeout(() => {
      record.idleTimer = undefined;
      if (record.holder === activeHolder(record.surface)) {
        void giveToDefault(botId, record).catch(() => {});
      }
    }, idleReturnMs);
  };

  /** Arm the idle return while the active holder holds; otherwise stand down. */
  const syncIdle = (botId: string, record: ControlRecord): void => {
    if (record.holder === activeHolder(record.surface)) armIdle(botId, record);
    else clearIdle(record);
  };

  const giveToDefault = async (botId: string, record: ControlRecord): Promise<ControlState> => {
    clearIdle(record);
    if (record.signIn) return snapshot(record);
    setHolder(record, DEFAULT_HOLDER[record.surface]);
    record.request = null;
    wake(record);
    return announce(botId, record);
  };

  // Every local handle reaches the same physical Mac. Transfer its entire
  // screen, not just one conversation's permission. Mutate all holders before
  // awaiting announcements so simultaneous hand-offs cannot leave two drivers.
  const releaseOtherLocalHolders = (exceptBotId?: string): Promise<ControlState>[] => {
    const announcements: Promise<ControlState>[] = [];
    for (const record of records.values()) {
      if (record.surface !== "local" || record.botId === exceptBotId || record.holder !== "bot") {
        continue;
      }
      clearIdle(record);
      setHolder(record, "owner");
      record.request = null;
      wake(record);
      announcements.push(announce(record.botId, record));
    }
    return announcements;
  };

  return {
    snapshot: (botId, surface = COMPUTER_SURFACE_DEFAULT) => snapshot(recordFor(botId, surface)),
    generation: (botId, surface = COMPUTER_SURFACE_DEFAULT) => recordFor(botId, surface).generation,

    async takeOver(botId, surface = COMPUTER_SURFACE_DEFAULT) {
      const released = surface === "local" ? releaseOtherLocalHolders(botId) : [];
      const record = recordFor(botId, surface);
      if (record.holder === "owner") {
        syncIdle(botId, record);
        await Promise.all(released);
        return snapshot(record);
      }
      setHolder(record, "owner");
      record.request = null;
      delete record.notice;
      syncIdle(botId, record);
      wake(record);
      const [result] = await Promise.all([announce(botId, record), ...released]);
      return result;
    },

    async returnControl(botId, surface = COMPUTER_SURFACE_DEFAULT) {
      const record = recordFor(botId, surface);
      if (record.signIn)
        throw new Error("Finish private sign-in before returning computer control.");
      const released = surface === "local" ? releaseOtherLocalHolders(botId) : [];
      if (record.holder === "bot") {
        syncIdle(botId, record);
        await Promise.all(released);
        return snapshot(record);
      }
      setHolder(record, "bot");
      record.request = null;
      delete record.notice;
      syncIdle(botId, record);
      wake(record);
      const [result] = await Promise.all([announce(botId, record), ...released]);
      return result;
    },

    async protectSignIn(botId, signIn, notice) {
      for (const surface of ["own", "local"] as const) {
        const record = recordFor(botId, surface);
        // Local never carries a notice, so its announcement is as before.
        const next = surface === "own" ? notice : undefined;
        const changed =
          record.signIn?.id !== signIn.id ||
          record.holder !== "owner" ||
          record.announcedSignInId !== signIn.id ||
          record.announcedNotice !== next;
        clearIdle(record);
        setHolder(record, "owner");
        record.signIn = { ...signIn };
        record.request = null;
        if (next) record.notice = next;
        else delete record.notice;
        wake(record);
        if (changed) {
          await announce(botId, record);
          record.announcedSignInId = signIn.id;
          record.announcedNotice = next;
        }
      }
    },

    async releaseSignIn(botId, signInId, notice) {
      for (const surface of ["own", "local"] as const) {
        const record = recordFor(botId, surface);
        if (record.signIn?.id !== signInId) continue;
        delete record.signIn;
        delete record.announcedSignInId;
        delete record.announcedNotice;
        // The own announcement says why an idle hold ended; local returns plainly.
        if (surface === "own" && notice) record.notice = notice;
        else delete record.notice;
        // Explicit completion returns only the sandbox. A local grant still
        // requires a fresh hand-off after private sign-in.
        await giveToDefault(botId, record).catch(() => {});
      }
    },

    touch(botId, surface = COMPUTER_SURFACE_DEFAULT) {
      const record = recordFor(botId, surface);
      if (record.holder === activeHolder(record.surface)) armIdle(botId, record);
    },

    waitForBot(botId, signal, surface = COMPUTER_SURFACE_DEFAULT) {
      const record = recordFor(botId, surface);
      return until(record, () => record.holder === "bot" || !!record.signIn, signal).then(() => {
        if (record.signIn) throw new Error("Private sign-in is in progress.");
      });
    },

    async requestOwner(botId, reason, signal, surface = COMPUTER_SURFACE_DEFAULT, kind) {
      const record = recordFor(botId, surface);
      if (record.signIn) return "aborted";
      // An owner who already holds the desktop has answered; wait for the
      // hand-back. Otherwise the next takeover (a new generation) is theirs.
      const answered = record.holder === "owner" ? 0 : record.generation + 1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      // The reason reaches the owner either way: as the pending request, or
      // on the control bar while they already hold the desktop.
      record.request = kind ? { reason, kind } : { reason };
      delete record.notice;
      await announce(botId, record);
      if (record.holder === "bot") {
        // The clock runs only until the owner shows up; once they hold the
        // desktop the idle hand-back is the limit.
        timer = setTimeout(() => {
          if (record.holder === "owner" || record.generation >= answered) return;
          timedOut = true;
          wake(record);
        }, handoffTimeoutMs);
      }
      try {
        await until(
          record,
          () =>
            !!record.signIn ||
            timedOut ||
            (record.holder === "bot" && record.generation >= answered),
          signal,
        );
      } catch {
        return await withdraw(botId, record, "aborted");
      } finally {
        clearTimeout(timer);
      }
      if (record.signIn) return withdraw(botId, record, "aborted");
      if (timedOut) return withdraw(botId, record, "timeout");
      return "returned";
    },

    async reset(botId, surface = COMPUTER_SURFACE_DEFAULT) {
      const record = records.get(keyFor(botId, surface));
      if (!record) return;
      if (record.signIn) {
        clearIdle(record);
        record.generation += 1;
        return;
      }
      const resting = DEFAULT_HOLDER[record.surface];
      const changed = record.holder !== resting || record.request !== null;
      clearIdle(record);
      record.holder = resting;
      record.request = null;
      delete record.notice;
      record.generation += 1;
      wake(record);
      if (changed) await announce(botId, record).catch(() => {});
    },
  };

  async function withdraw(botId: string, record: ControlRecord, outcome: HandoffOutcome) {
    if (record.request) {
      record.request = null;
      await announce(botId, record).catch(() => {});
    }
    return outcome;
  }
}
