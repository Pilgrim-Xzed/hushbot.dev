import type { CheckoutResult, PlanId, PlanTerm } from "@hush/contracts";
import { TERM_DAYS } from "@hush/contracts";
import type { Subscription } from "./domain.js";
import { isSubscriptionActive } from "./entitlements.js";
import type { Repos } from "./repos.js";
import { NoTeamError } from "./teams.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CheckoutRequest {
  teamId: string;
  planId: PlanId;
  term: PlanTerm;
}

/**
 * Provider-neutral payment collection. Vendor SDKs live only in adapters; the
 * core never learns who paid or how — only the team, plan and term.
 */
export interface BillingProvider {
  readonly id: string;
  /** Collects payment for a team's plan term. "complete" means paid now; "redirect" hands off to a hosted page. */
  checkout(request: CheckoutRequest): Promise<CheckoutResult>;
}

/** Self-host default: every checkout completes instantly, no payment taken. */
export function createLocalBillingProvider(): BillingProvider {
  return {
    id: "local",
    async checkout() {
      return { status: "complete" };
    },
  };
}

export interface BillingDeps {
  repos: Repos;
  now: () => Date;
  billing: BillingProvider;
}

/**
 * Buys one term of a plan for the user's team. A completed checkout extends
 * an active subscription to the same plan from its current end; anything else
 * (a plan change, a lapsed or missing subscription) starts a fresh period from
 * now. A redirect changes nothing: `subscription` is the current record, or
 * null when the team has none.
 */
export async function subscribe(
  deps: BillingDeps,
  input: { userId: string; planId: PlanId; term: PlanTerm },
): Promise<{ subscription: Subscription | null; checkout: CheckoutResult }> {
  const team = await deps.repos.teams.findByOwnerId(input.userId);
  if (!team) throw new NoTeamError();
  const checkout = await deps.billing.checkout({
    teamId: team.id,
    planId: input.planId,
    term: input.term,
  });
  const existing = await deps.repos.subscriptions.findByTeamId(team.id);
  if (checkout.status !== "complete") return { subscription: existing, checkout };

  const now = deps.now();
  const termMs = TERM_DAYS[input.term] * DAY_MS;
  const extending =
    existing !== null && existing.planId === input.planId && isSubscriptionActive(existing, now);
  const periodStart = extending ? existing.currentPeriodEnd : now;
  const subscription: Subscription = {
    teamId: team.id,
    planId: input.planId,
    term: input.term,
    provider: deps.billing.id,
    currentPeriodEnd: new Date(periodStart.getTime() + termMs),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await deps.repos.subscriptions.save(subscription);
  return { subscription, checkout };
}
