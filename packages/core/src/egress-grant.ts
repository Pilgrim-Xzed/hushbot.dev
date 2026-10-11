import type { EgressState } from "@hush/contracts";
import type { ScreenRef } from "./computer.js";
import { sharedMachineId } from "./computer.js";
import type { Bot, EgressGrant, WorkspaceEgressGrant } from "./domain.js";
import type { Repos } from "./repos.js";

/** A grant routes a bot's browser through its owner's Mac while it exists and is unrevoked. */
export function isEgressGrantActive<T extends EgressGrant | WorkspaceEgressGrant>(
  grant: T | null,
): grant is T {
  return grant !== null && grant.revokedAt === null;
}

/**
 * The grant as the owner sees it on the wire. Carries no device id, link id
 * or address — only whether the bot browses through the owner's Mac and since when.
 */
export function egressGrantState(grant: EgressGrant | WorkspaceEgressGrant | null): EgressState {
  const scope = grant && "userId" in grant ? { scope: "workspace" as const } : {};
  return isEgressGrantActive(grant)
    ? { on: true, since: grant.createdAt.toISOString(), ...scope }
    : { on: false, since: null, ...scope };
}

/** The bot whose grant decides a bot's egress: a task session follows its parent. */
export function egressGrantBotId(bot: Pick<Bot, "id" | "parentBotId">): string {
  return bot.parentBotId ?? bot.id;
}

/** Workspace consent is authoritative; revoking it must not revive an older bot grant. */
export async function effectiveEgressGrant(
  repos: Pick<Repos, "egressGrants">,
  bot: Pick<Bot, "id" | "parentBotId" | "userId">,
): Promise<EgressGrant | WorkspaceEgressGrant | null> {
  return (
    (await repos.egressGrants.findByWorkspace(bot.userId)) ??
    (await repos.egressGrants.findByBot(egressGrantBotId(bot)))
  );
}

/** A screen whose browser leaves through its owner's Mac, over the link `linkId` names. */
export interface EgressRoute {
  screenId: string;
  linkId: string;
}

/**
 * A workspace choice routes all of the owner's current and future screens.
 * Without one, legacy bot grants apply, with task sessions following parents.
 * A screen whose owner cannot be told, or that is not on that owner's machine,
 * throws, so the caller fails closed instead of clearing the machine's routes.
 */
export async function egressRoutesFor(
  repos: Pick<Repos, "bots" | "egressGrants">,
  screen: ScreenRef,
): Promise<EgressRoute[]> {
  const bot = screen.screenId === null ? null : await repos.bots.findById(screen.screenId);
  if (!bot || sharedMachineId(bot.userId) !== screen.machineId) {
    throw new Error("The computer's owner is unknown.");
  }
  const [bots, workspace] = await Promise.all([
    repos.bots.listByUserId(bot.userId),
    repos.egressGrants.findByWorkspace(bot.userId),
  ]);
  if (workspace) {
    return isEgressGrantActive(workspace)
      ? bots.map((each) => ({ screenId: each.id, linkId: workspace.linkId }))
      : [];
  }
  const grants = await repos.egressGrants.listActiveByUser(bot.userId);
  const links = new Map(grants.map((grant) => [grant.botId, grant.linkId]));
  return bots.flatMap((each) => {
    const linkId = links.get(egressGrantBotId(each));
    return linkId ? [{ screenId: each.id, linkId }] : [];
  });
}
