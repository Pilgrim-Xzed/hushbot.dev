import { randomUUID } from "node:crypto";
import type {
  ComputerAppId,
  ComputerSignInState,
  ComputerSurface,
  ComputerControl as ControlState,
} from "@hush/contracts";
import { requireBot } from "./chat.js";
import type { ComputerControl } from "./computer-control.js";
import type { ComputerSignIn } from "./domain.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";

export const PRIVATE_SIGN_IN_NOTICE =
  "Private sign-in is in progress. No computer access is available until the owner explicitly finishes it. Continue only with work that needs no computer.";

export class ComputerSignInRequiredError extends Error {
  constructor() {
    super(PRIVATE_SIGN_IN_NOTICE);
    this.name = "ComputerSignInRequiredError";
  }
}

export interface ComputerSignInDeps {
  repos: Repos;
  locks: BotLocks;
  control: ComputerControl;
  now: () => Date;
}

/** An owner who has not typed on the private screen for this long is reminded. */
export const SIGN_IN_REMIND_IDLE_MS = 15 * 60_000;
/** An owner who has not typed on the private screen for this long loses the hold. */
export const SIGN_IN_RELEASE_IDLE_MS = 60 * 60_000;
/**
 * `lastInputAt` is written at most once per `SIGN_IN_TOUCH_MS`, so the owner
 * may have typed that much after it; the sweep allows for it.
 */
export const SIGN_IN_TOUCH_MS = 30_000;

/** The own-surface line a standing hold carries once its owner has been reminded. */
export const signInNotice = (hold: Pick<ComputerSignIn, "remindedAt">) =>
  hold.remindedAt ? ("sign-in-idle" as const) : undefined;

/**
 * One key per owner across every bot, task, surface and API process: computer
 * work takes its shared side, so bots run in parallel on their own screens;
 * starting or finishing a private sign-in takes its exclusive side.
 */
export function computerOwnerLock(userId: string): string {
  return `computer-owner:${userId}`;
}

/** The shared side: bot work and owner routes run alongside each other; a sign-in drains them. */
export function withSharedComputerLock<T>(
  locks: BotLocks,
  userId: string,
  work: () => Promise<T>,
): Promise<T> {
  return locks.withLock(computerOwnerLock(userId), work, { mode: "shared" });
}

export function wireComputerSignIn(hold: ComputerSignIn): ComputerSignInState {
  return {
    id: hold.id,
    botId: hold.botId,
    appId: hold.appId,
    ...(hold.requestBlockId ? { requestBlockId: hold.requestBlockId } : {}),
    startedAt: hold.startedAt.toISOString(),
  };
}

/** Never caches the privacy boundary; repo failures also prevent access. */
export async function withComputerAccess<T>(
  deps: Pick<ComputerSignInDeps, "repos" | "locks">,
  userId: string,
  work: () => Promise<T>,
): Promise<T> {
  return withSharedComputerLock(deps.locks, userId, async () => {
    if (await deps.repos.computerSignIns.findByUserId(userId)) {
      throw new ComputerSignInRequiredError();
    }
    const result = await work();
    // Begin's exclusive side drains and bars this shared side in every
    // process. Re-check anyway before any observation or file content leaves.
    if (await deps.repos.computerSignIns.findByUserId(userId)) {
      throw new ComputerSignInRequiredError();
    }
    return result;
  });
}

/**
 * Exclusive: waits for every bot's in-flight computer work to finish, then
 * bars new work until the hold ends. The optional owner navigation runs
 * behind that drain.
 */
export async function beginComputerSignIn(
  deps: ComputerSignInDeps,
  input: { userId: string; botId: string; appId: ComputerAppId; requestBlockId?: string },
  prepare?: (hold: ComputerSignIn) => Promise<void>,
): Promise<ComputerSignIn> {
  return deps.locks.withLock(computerOwnerLock(input.userId), async () => {
    await requireBot(deps, input.userId, input.botId);
    let hold = await deps.repos.computerSignIns.findByUserId(input.userId);
    if (hold) {
      if (
        hold.botId !== input.botId ||
        hold.appId !== input.appId ||
        hold.requestBlockId !== (input.requestBlockId ?? null)
      ) {
        throw new ComputerSignInRequiredError();
      }
      // Opening the same destination again is owner input: the row below is
      // the post-touch one, so a cleared reminder is never re-announced.
      const at = await touchComputerSignIn(deps, hold.userId, wireComputerSignIn(hold));
      if (at) hold = { ...hold, lastInputAt: at, remindedAt: null };
    } else {
      const startedAt = deps.now();
      hold = {
        id: randomUUID(),
        userId: input.userId,
        botId: input.botId,
        appId: input.appId,
        requestBlockId: input.requestBlockId ?? null,
        startedAt,
        lastInputAt: startedAt,
        remindedAt: null,
      };
      await deps.repos.computerSignIns.create(hold);
    }
    // Protect all currently known screens too: no process-local idle timer
    // should announce an automatic return while the durable hold remains.
    const signIn = wireComputerSignIn(hold);
    for (const bot of await deps.repos.bots.listByUserId(input.userId)) {
      await deps.control.protectSignIn(bot.id, signIn, signInNotice(hold));
    }
    await prepare?.(hold);
    return hold;
  });
}

/** Only this exact explicit hold may end; a stale receipt never releases a newer one. */
export async function finishComputerSignIn(
  deps: ComputerSignInDeps,
  input: { userId: string; botId: string; signInId: string; requestBlockId?: string },
): Promise<boolean> {
  return deps.locks.withLock(computerOwnerLock(input.userId), async () => {
    await requireBot(deps, input.userId, input.botId);
    const hold = await deps.repos.computerSignIns.findByUserId(input.userId);
    if (
      !hold ||
      hold.id !== input.signInId ||
      hold.botId !== input.botId ||
      (input.requestBlockId !== undefined && hold.requestBlockId !== input.requestBlockId)
    ) {
      return false;
    }
    return releaseHeldSignIn(deps, hold);
  });
}

/**
 * Ends a standing hold: the mirror is restored first (after a restart; a
 * record that already matches, notice included, announces nothing), then the
 * exact row goes, then every owner bot announces the return. Call inside the
 * owner key's exclusive section; never requests it (re-entry throws, and
 * Postgres refuses an upgrade).
 */
async function releaseHeldSignIn(
  deps: ComputerSignInDeps,
  hold: ComputerSignIn,
  notice?: "sign-in-ended",
): Promise<boolean> {
  const bots = await deps.repos.bots.listByUserId(hold.userId);
  const signIn = wireComputerSignIn(hold);
  for (const bot of bots) await deps.control.protectSignIn(bot.id, signIn, signInNotice(hold));
  if (!(await deps.repos.computerSignIns.delete(hold.userId, hold.id))) return false;
  for (const bot of bots) await deps.control.releaseSignIn(bot.id, hold.id, notice);
  return true;
}

/**
 * Owner input on the private screen: records the time (at most once per
 * `SIGN_IN_TOUCH_MS`, at once while a reminder stands) and clears the
 * reminder. Re-protecting without a notice announces only where a reminder
 * stood, so steady typing costs no events. Returns the recorded time, or null
 * when nothing was written. Call inside the owner key's section (either
 * side); never requests it.
 */
export async function touchComputerSignIn(
  deps: ComputerSignInDeps,
  userId: string,
  signIn: ComputerSignInState,
): Promise<Date | null> {
  const at = deps.now();
  const unlessAfter = new Date(at.getTime() - SIGN_IN_TOUCH_MS);
  if (!(await deps.repos.computerSignIns.touch(userId, signIn.id, at, unlessAfter))) return null;
  for (const bot of await deps.repos.bots.listByUserId(userId)) {
    await deps.control.protectSignIn(bot.id, signIn);
  }
  return at;
}

/**
 * Reminds the owner of a hold idle for `SIGN_IN_REMIND_IDLE_MS` and ends one
 * idle for `SIGN_IN_RELEASE_IDLE_MS`, counting from the latest input the row
 * could stand for. Each due hold is handled in its own exclusive section,
 * which drains and bars every bot's computer work, so the re-read always
 * sees the touch that preceded it. The reminder is announced before it is
 * recorded: a failed announcement leaves the row unreminded for the next
 * tick, and a record already carrying the notice announces nothing twice.
 * Call from outside any owner-key section (a timer), never from a route or
 * a tool.
 */
export async function sweepComputerSignIns(
  deps: ComputerSignInDeps,
): Promise<{ reminded: number; released: number }> {
  const at = deps.now().getTime();
  const remindSince = new Date(at - SIGN_IN_REMIND_IDLE_MS - SIGN_IN_TOUCH_MS);
  const releaseSince = new Date(at - SIGN_IN_RELEASE_IDLE_MS - SIGN_IN_TOUCH_MS);
  let reminded = 0;
  let released = 0;
  for (const stale of await deps.repos.computerSignIns.listIdle(remindSince, releaseSince)) {
    await deps.locks
      .withLock(computerOwnerLock(stale.userId), async () => {
        const hold = await deps.repos.computerSignIns.findByUserId(stale.userId);
        if (!hold || hold.id !== stale.id) return;
        const idleMs = deps.now().getTime() - (hold.lastInputAt.getTime() + SIGN_IN_TOUCH_MS);
        if (idleMs >= SIGN_IN_RELEASE_IDLE_MS) {
          if (await releaseHeldSignIn(deps, hold, "sign-in-ended")) released += 1;
          return;
        }
        if (idleMs < SIGN_IN_REMIND_IDLE_MS || hold.remindedAt) return;
        const signIn = wireComputerSignIn(hold);
        for (const bot of await deps.repos.bots.listByUserId(hold.userId)) {
          await deps.control.protectSignIn(bot.id, signIn, "sign-in-idle");
        }
        if (await deps.repos.computerSignIns.remind(hold.userId, hold.id, deps.now()))
          reminded += 1;
      })
      .catch(() => {});
  }
  return { reminded, released };
}

/** Server snapshots derive privacy from persisted owner state, including after restart. */
export async function effectiveComputerControl(
  deps: Pick<ComputerSignInDeps, "repos" | "control">,
  input: { userId: string; botId: string; surface?: ComputerSurface },
): Promise<ControlState> {
  await requireBot(deps, input.userId, input.botId);
  const stale = deps.control.snapshot(input.botId, input.surface).signIn;
  const hold = await deps.repos.computerSignIns.findByUserId(input.userId);
  if (hold) {
    return {
      holder: "owner",
      request: null,
      signIn: wireComputerSignIn(hold),
      ...(hold.remindedAt ? { notice: "sign-in-idle" as const } : {}),
    };
  }
  // Another process may have explicitly finished. Exact-id release cannot
  // clear a newer in-process hold that arrived after the repository read.
  if (stale) await deps.control.releaseSignIn(input.botId, stale.id);
  return deps.control.snapshot(input.botId, input.surface);
}
