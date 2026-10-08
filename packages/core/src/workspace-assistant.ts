import type { Bot } from "./domain.js";
import { SubscriptionRequiredError } from "./entitlements.js";
import type { BotLocks } from "./locks.js";
import type { ServiceDeps } from "./services.js";
import { isWorkspaceAssistant, workspaceAssistantId } from "./workspace-assistant-identity.js";

export { isWorkspaceAssistant, workspaceAssistantId } from "./workspace-assistant-identity.js";

/**
 * One persistent assistant per account. Provisioning stores only its identity;
 * it neither starts a computer nor asks a model to run.
 */
export async function ensureWorkspaceAssistant(
  deps: ServiceDeps & { locks: BotLocks },
  userId: string,
): Promise<Bot> {
  return deps.locks.withLock(`user:${userId}`, async () => {
    // Exploration may create the identity without a plan, but only in its owner's workspace.
    if (!(await deps.repos.teams.findByOwnerId(userId)))
      throw new SubscriptionRequiredError("no_team");
    const id = workspaceAssistantId(userId);
    const existing = await deps.repos.bots.findById(id);
    if (existing) {
      if (existing.userId !== userId || !isWorkspaceAssistant(existing)) {
        throw new Error("Workspace assistant unavailable");
      }
      return existing;
    }
    const bot: Bot = {
      id,
      userId,
      name: "Hush",
      description: "Your workspace assistant.",
      character: "hush",
      computerType: "container",
      createdAt: deps.now(),
    };
    try {
      await deps.repos.bots.create(bot);
      return bot;
    } catch (error) {
      // Another API process may have inserted the same reserved primary key.
      // Recover only its canonical, owned record; preserve other write failures.
      const winner = await deps.repos.bots.findById(id).catch(() => null);
      if (winner?.userId === userId && isWorkspaceAssistant(winner)) return winner;
      throw error;
    }
  });
}
