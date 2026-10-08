import type {
  BotComputerType,
  Me,
  Plan,
  PlanId,
  SubscriptionRequiredReason,
} from "@hush/contracts";
import { findPlan, PLANS, SUBSCRIPTION_REQUIRED_REASONS } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { ChoiceBriefContent, ChoiceTrait } from "../Choice";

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

/** How each computer type reads inside a plan's computers line. */
const COMPUTER_WORDS: Record<BotComputerType, string> = {
  cloud: "cloud",
  container: "local",
  confidential: "confidential",
};
const COMPUTER_ORDER: readonly BotComputerType[] = ["cloud", "container", "confidential"];

/** "Cloud computers" or "Cloud, local and confidential computers". */
export function computersLine(plan: Plan): string {
  const words = COMPUTER_ORDER.filter((type) => plan.computers.includes(type)).map(
    (type) => COMPUTER_WORDS[type],
  );
  const last = words.pop() ?? "";
  const list = words.length > 0 ? `${words.join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} computers`;
}

export function botsLine(plan: Plan): string {
  return `${plan.maxBots} ${plan.maxBots === 1 ? "bot" : "bots"}`;
}

/**
 * A plan's pips, read from the catalog: room for bots (ranked among the plans), how many
 * computer types it includes, and the most private of them (Confidential on a private
 * model; local on this machine; cloud seen by a provider). Every type requires active
 * coverage.
 */
export function planTraits(plan: Plan): ChoiceTrait[] {
  const rank = [...PLANS].sort((a, b) => a.maxBots - b.maxBots).findIndex((p) => p.id === plan.id);
  const privacy = plan.computers.includes("confidential")
    ? 3
    : plan.computers.includes("container")
      ? 2
      : 1;
  return [
    { label: "Bots", level: rank + 1 },
    { label: "Computers", level: plan.computers.length },
    { label: "Private", level: privacy },
  ];
}

const PLAN_BRIEFS: Record<PlanId, (plan: Plan) => ChoiceBriefContent> = {
  restricted: (plan) => ({
    bestFor: "Best for one bot doing everyday tasks.",
    pros: [`${botsLine(plan)}, with a cloud or local computer.`, "Chat and scheduled tasks."],
    cons: ["No Confidential computers: no private model.", `Room for ${botsLine(plan)}.`],
  }),
  classified: (plan) => ({
    bestFor: "Best for a small crew doing private work.",
    pros: [
      `Up to ${botsLine(plan)}.`,
      "Every computer type, including Confidential.",
      "Each bot gets the computer that suits its work.",
    ],
    cons: [`${botsLine(plan)} at most.`],
  }),
  top_secret: (plan) => ({
    bestFor: "Best for running many bots side by side.",
    pros: [
      `Up to ${botsLine(plan)}.`,
      "Every computer type, including Confidential.",
      "Room to grow without switching plans.",
    ],
    cons: ["More room than a small crew needs."],
  }),
};

/** What a plan is good for and what it costs you, beside the plan's row. */
export function planBrief(plan: Plan): ChoiceBriefContent {
  return PLAN_BRIEFS[plan.id](plan);
}
