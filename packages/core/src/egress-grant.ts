import type { EgressState } from "@hush/contracts";
import type { ScreenRef } from "./computer.js";
import { sharedMachineId } from "./computer.js";
import type { Bot, EgressGrant } from "./domain.js";
import type { Repos } from "./repos.js";

/** A grant routes a bot's browser through its owner's Mac while it exists and is unrevoked. */
export function isEgressGrantActive(grant: EgressGrant | null): grant is EgressGrant {
  return grant !== null && grant.revokedAt === null;
}

/**
 * The grant as the owner sees it on the wire. Carries no device id, link id
 * or address — only whether the bot browses through the owner's Mac and since when.
 */
export function egressGrantState(grant: EgressGrant | null): EgressState {
  return isEgressGrantActive(grant)
    ? { on: true, since: grant.createdAt.toISOString() }
    : { on: false, since: null };
}

/** The bot whose grant decides a bot's egress: a task session follows its parent. */
export function egressGrantBotId(bot: Pick<Bot, "id" | "parentBotId">): string {
  return bot.parentBotId ?? bot.id;
}

/** A screen whose browser leaves through its owner's Mac, over the link `linkId` names. */
export interface EgressRoute {
  screenId: string;
  linkId: string;
}

/**
 * Every screen on the machine `screen` is on whose browser goes through its
 * owner's Mac: each of the owner's bots whose grant (its parent's, for a task
 * session) is active. A screen whose owner cannot be told, or that is not on
 * that owner's machine, throws, so the caller fails closed instead of
 * clearing the machine's routes.
 */
export async function egressRoutesFor(
  repos: Pick<Repos, "bots" | "egressGrants">,
  screen: ScreenRef,
): Promise<EgressRoute[]> {
  const bot = screen.screenId === null ? null : await repos.bots.findById(screen.screenId);
  if (!bot || sharedMachineId(bot.userId) !== screen.machineId) {
    throw new Error("The computer's owner is unknown.");
  }
  const [bots, grants] = await Promise.all([
    repos.bots.listByUserId(bot.userId),
    repos.egressGrants.listActiveByUser(bot.userId),
  ]);
  const links = new Map(grants.map((grant) => [grant.botId, grant.linkId]));
  return bots.flatMap((each) => {
    const linkId = links.get(egressGrantBotId(each));
    return linkId ? [{ screenId: each.id, linkId }] : [];
  });
}
