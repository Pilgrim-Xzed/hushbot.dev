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
    } else {
      hold = {
        id: randomUUID(),
        userId: input.userId,
        botId: input.botId,
        appId: input.appId,
        requestBlockId: input.requestBlockId ?? null,
        startedAt: deps.now(),
      };
      await deps.repos.computerSignIns.create(hold);
    }
    // Protect all currently known screens too: no process-local idle timer
    // should announce an automatic return while the durable hold remains.
    const signIn = wireComputerSignIn(hold);
    for (const bot of await deps.repos.bots.listByUserId(input.userId)) {
      await deps.control.protectSignIn(bot.id, signIn);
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
    const bots = await deps.repos.bots.listByUserId(input.userId);
    // Restore the in-process barrier after restart before removing the row.
    for (const bot of bots) await deps.control.protectSignIn(bot.id, wireComputerSignIn(hold));
    if (!(await deps.repos.computerSignIns.delete(input.userId, input.signInId))) return false;
    for (const bot of bots) await deps.control.releaseSignIn(bot.id, hold.id);
    return true;
  });
}

/** Server snapshots derive privacy from persisted owner state, including after restart. */
export async function effectiveComputerControl(
  deps: Pick<ComputerSignInDeps, "repos" | "control">,
  input: { userId: string; botId: string; surface?: ComputerSurface },
): Promise<ControlState> {
  await requireBot(deps, input.userId, input.botId);
  const stale = deps.control.snapshot(input.botId, input.surface).signIn;
  const hold = await deps.repos.computerSignIns.findByUserId(input.userId);
  if (hold) return { holder: "owner", request: null, signIn: wireComputerSignIn(hold) };
  // Another process may have explicitly finished. Exact-id release cannot
  // clear a newer in-process hold that arrived after the repository read.
  if (stale) await deps.control.releaseSignIn(input.botId, stale.id);
  return deps.control.snapshot(input.botId, input.surface);
}
