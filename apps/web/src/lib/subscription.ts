import type { Me, Plan, PlanId, SubscriptionRequiredReason } from "@hush/contracts";
import { findPlan, SUBSCRIPTION_REQUIRED_REASONS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { ChoiceBriefContent } from "./types";

/** The plan the team holds right now; null without one or once it expired. */
export function activePlan(me: Pick<Me, "subscription">): Plan | null {
  const subscription = me.subscription;
  return subscription?.status === "active" ? findPlan(subscription.planId) : null;
}

/** Why a gated procedure refused (402), or null for any other failure. */
export function subscriptionRefusal(error: unknown): SubscriptionRequiredReason | null {
  if (!(error instanceof ORPCError) || error.code !== "SUBSCRIPTION_REQUIRED") return null;
  const reason: unknown = (error.data as { reason?: unknown } | undefined)?.reason;
  return SUBSCRIPTION_REQUIRED_REASONS.find((known) => known === reason) ?? "no_subscription";
}

export function botsLine(plan: Plan): string {
  return `${plan.maxBots} ${plan.maxBots === 1 ? "bot" : "bots"}`;
}

/** Every plan runs its bots on the private model; plans differ only in room for bots. */
const PLAN_BRIEFS: Record<PlanId, (plan: Plan) => ChoiceBriefContent> = {
  restricted: (plan) => ({
    bestFor: "Best for one bot doing everyday tasks.",
    pros: [`${botsLine(plan)} on the private model.`, "Chat and scheduled tasks."],
    cons: [`Room for ${botsLine(plan)}.`],
  }),
  classified: (plan) => ({
    bestFor: "Best for a small crew doing private work.",
    pros: [`Up to ${botsLine(plan)}.`, "Every bot on the private model."],
    cons: [`${botsLine(plan)} at most.`],
  }),
  top_secret: (plan) => ({
    bestFor: "Best for running many bots side by side.",
    pros: [
      `Up to ${botsLine(plan)}.`,
      "Every bot on the private model.",
      "Room to grow without switching plans.",
    ],
    cons: ["More room than a small crew needs."],
  }),
};

/** What a plan is good for and what it costs you, beside the plan's row. */
export function planBrief(plan: Plan): ChoiceBriefContent {
  return PLAN_BRIEFS[plan.id](plan);
}
