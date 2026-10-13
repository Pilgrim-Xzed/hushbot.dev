import type { StandingGrantScope } from "@hush/contracts";
import type { ConnectionDeps } from "./connections.js";
import { findConnectedDestination } from "./connections.js";
import type { StandingGrant } from "./domain.js";
import { isStandingGrantActive } from "./marketing-items.js";

/**
 * Using a standing grant: the consent itself is created by an authorized
 * publish card (`marketing-answer.ts`) and listed or revoked through
 * `marketing-items.ts`; this is the gate a scheduled run passes to spend
 * one of the day's slots. A use is the item created under the grant (its
 * `grantId`); the count is read from those, so an item the owner approved in
 * the Feed or on a card never spends a slot.
 */
export type StandingGrantDeps = Pick<ConnectionDeps, "repos" | "now" | "locks">;

/** 00:00 UTC of the day `now` falls on: "today" for a cap that no zone is stored for. */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Ends every live grant of the bot (bot deletion). Returns how many were live. */
export async function revokeStandingGrantsForBot(
  deps: Pick<StandingGrantDeps, "repos" | "now">,
  botId: string,
): Promise<number> {
  const now = deps.now();
  let revoked = 0;
  for (const grant of await deps.repos.standingGrants.listByBot(botId)) {
    if (grant.revokedAt !== null) continue;
    await deps.repos.standingGrants.update({ ...grant, revokedAt: now });
    revoked += 1;
  }
  return revoked;
}

export type StandingGrantUse<T> =
  | { status: "used"; grant: StandingGrant; value: T }
  /** No live grant covers this scope and destination. */
  | { status: "none" }
  /** The grant's destination is no longer connected. */
  | { status: "disconnected"; grant: StandingGrant }
  /** Today's cap is spent. */
  | { status: "capped"; grant: StandingGrant };

/**
 * Runs `work` under the newest live grant for the scope and destination
 * when today still has room, holding a per-destination lock so two
 * scheduled runs cannot both take the last slot. `work` must create the
 * item that counts as the use: at `destinationId`, with `grantId` set to the
 * grant's id. Nothing is called when no grant applies.
 */
export async function useStandingGrant<T>(
  deps: StandingGrantDeps,
  input: { botId: string; scope: StandingGrantScope; destinationId: string },
  work: (grant: StandingGrant) => Promise<T>,
): Promise<StandingGrantUse<T>> {
  return deps.locks.withLock(`grant:${input.botId}:${input.destinationId}`, async () => {
    const now = deps.now();
    const grant = (await deps.repos.standingGrants.listByBot(input.botId)).find(
      (each) =>
        each.scope === input.scope &&
        each.destinationId === input.destinationId &&
        isStandingGrantActive(each, now),
    );
    if (!grant) return { status: "none" };
    const target = await findConnectedDestination(deps, {
      botId: input.botId,
      destinationId: input.destinationId,
    });
    if (!target) return { status: "disconnected", grant };
    const used = await deps.repos.standingGrants.countUsedToday(grant, now);
    if (used >= grant.cap) return { status: "capped", grant };
    return { status: "used", grant, value: await work(grant) };
  });
}
