import type { BotComputerType } from "./domain.js";

/**
 * The plan catalog: pure data with no runtime dependencies, so static pages
 * can import it (`@hush/contracts/plans`) without pulling in zod.
 */
export const PLAN_IDS = ["restricted", "classified", "top_secret"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const PLAN_TERMS = ["month", "year"] as const;
export type PlanTerm = (typeof PLAN_TERMS)[number];

/** Days a purchased term lasts. Plans never auto-renew. */
export const TERM_DAYS: Record<PlanTerm, number> = { month: 30, year: 365 };

/** A year costs this many months ("2 months free"). */
export const YEAR_PRICE_MONTHS = 10;

export const PLAN_CURRENCY = "USD";

export type Plan = {
  id: PlanId;
  name: string;
  tagline: string;
  maxBots: number;
  computers: readonly BotComputerType[];
  /** Monthly launch price in PLAN_CURRENCY; null only for unpublished plans. */
  monthlyPrice: number | null;
  recommended: boolean;
};

export const PLANS: readonly Plan[] = [
  {
    id: "restricted",
    name: "Restricted",
    tagline: "One quiet helper.",
    maxBots: 1,
    computers: ["cloud", "container"],
    monthlyPrice: 19,
    recommended: false,
  },
  {
    id: "classified",
    name: "Classified",
    tagline: "A small crew, sealed.",
    maxBots: 5,
    computers: ["cloud", "container", "confidential"],
    monthlyPrice: 49,
    recommended: true,
  },
  {
    id: "top_secret",
    name: "Top Secret",
    tagline: "Everything, under seal.",
    maxBots: 20,
    computers: ["cloud", "container", "confidential"],
    monthlyPrice: 149,
    recommended: false,
  },
];

/** Throws on an unknown id: plan ids are validated before they reach here. */
export function findPlan(id: PlanId): Plan {
  const plan = PLANS.find((candidate) => candidate.id === id);
  if (!plan) throw new Error("Unknown plan");
  return plan;
}

/** The price of one term; null while the monthly price is unannounced. */
export function termPrice(plan: Plan, term: PlanTerm): number | null {
  if (plan.monthlyPrice === null) return null;
  return term === "month" ? plan.monthlyPrice : plan.monthlyPrice * YEAR_PRICE_MONTHS;
}

/** The cheapest plan that includes a computer type (for "Included with Classified"). */
export function lowestPlanWith(computer: BotComputerType): Plan {
  const plan = PLANS.find((candidate) => candidate.computers.includes(computer));
  if (!plan) throw new Error("No plan includes this computer");
  return plan;
}

/** Whether the active plan includes a computer type. Every computer requires a plan. */
export function computerAllowed(plan: Plan | null, computer: BotComputerType): boolean {
  return plan?.computers.includes(computer) ?? false;
}
