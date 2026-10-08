import type {
  BotComputerType,
  Plan,
  SubscriptionRequiredReason,
  Subscription as WireSubscription,
} from "@hush/contracts";
import { findPlan } from "@hush/contracts";
import type { Subscription, Team } from "./domain.js";
import type { Repos } from "./repos.js";
import { isWorkspaceAssistant } from "./workspace-assistant-identity.js";

export interface EntitlementDeps {
  repos: Repos;
  now: () => Date;
}

/**
 * A server-enforced, plan-gated action on a bot with this computer type. Reads
 * are never gated. Every computer type requires an active subscription.
 */
export type GatedAction = {
  kind: "create_bot" | "send" | "start_computer";
  computerType: BotComputerType;
};

/** Thrown when the caller's team has no plan that covers the action. */
export class SubscriptionRequiredError extends Error {
  constructor(readonly reason: SubscriptionRequiredReason) {
    super("Subscription required");
    this.name = "SubscriptionRequiredError";
  }
}

export interface Entitlement {
  team: Team | null;
  subscription: Subscription | null;
  plan: Plan | null;
  /** True strictly before the subscription's currentPeriodEnd. */
  active: boolean;
}

export function isSubscriptionActive(subscription: Subscription, now: Date): boolean {
  return now.getTime() < subscription.currentPeriodEnd.getTime();
}

export async function getEntitlement(
  deps: Pick<EntitlementDeps, "repos">,
  userId: string,
  now: Date,
): Promise<Entitlement> {
  const team = await deps.repos.teams.findByOwnerId(userId);
  if (!team) return { team: null, subscription: null, plan: null, active: false };
  const subscription = await deps.repos.subscriptions.findByTeamId(team.id);
  if (!subscription) return { team, subscription: null, plan: null, active: false };
  return {
    team,
    subscription,
    plan: findPlan(subscription.planId),
    active: isSubscriptionActive(subscription, now),
  };
}

/**
 * Throws SubscriptionRequiredError unless the user's team may take the action.
 * Checked in order: team, subscription, expiry, the creation limit when applicable,
 * and the plan's computer types. The canonical workspace assistant and task
 * sessions are excluded from the regular-bot count; their runs remain gated.
 */
export async function requireEntitlement(
  deps: EntitlementDeps,
  userId: string,
  action: GatedAction,
): Promise<void> {
  const { team, subscription, plan, active } = await getEntitlement(deps, userId, deps.now());
  if (!team) throw new SubscriptionRequiredError("no_team");
  if (!subscription || !plan) throw new SubscriptionRequiredError("no_subscription");
  if (!active) throw new SubscriptionRequiredError("expired");
  if (action.kind === "create_bot") {
    const bots = await deps.repos.bots.listByUserId(userId);
    if (bots.filter((bot) => !bot.parentBotId && !isWorkspaceAssistant(bot)).length >= plan.maxBots) {
      throw new SubscriptionRequiredError("bot_limit");
    }
  }
  if (!plan.computers.includes(action.computerType)) {
    throw new SubscriptionRequiredError("computer_type");
  }
}

/** The wire form; `status` is computed from `now`, never stored. */
export function toWireSubscription(subscription: Subscription, now: Date): WireSubscription {
  return {
    planId: subscription.planId,
    term: subscription.term,
    status: isSubscriptionActive(subscription, now) ? "active" : "expired",
    currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
  };
}
