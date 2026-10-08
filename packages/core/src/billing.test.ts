import type { PlanId, PlanTerm } from "@hush/contracts";
import { CheckoutResultSchema, PLAN_IDS, PLAN_TERMS, TERM_DAYS } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { BillingProvider } from "./billing.js";
import { createLocalBillingProvider, subscribe } from "./billing.js";
import { getEntitlement } from "./entitlements.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { NoTeamError } from "./teams.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 4, 1);

/**
 * Offline conformance for any BillingProvider: a stable non-empty id, and a
 * checkout that answers every plan and term with a well-formed result. Real
 * providers run this against their offline/test mode.
 */
function describeBillingProviderConformance(name: string, factory: () => BillingProvider): void {
  describe(`${name} BillingProvider conformance`, () => {
    it("has a stable, non-empty id", () => {
      const provider = factory();
      expect(provider.id).toMatch(/^[a-z][a-z0-9_-]*$/);
      expect(factory().id).toBe(provider.id);
    });

    it("answers every plan and term with a well-formed checkout result", async () => {
      const provider = factory();
      for (const planId of PLAN_IDS) {
        for (const term of PLAN_TERMS) {
          const result = await provider.checkout({ teamId: "team-1", planId, term });
          expect(CheckoutResultSchema.safeParse(result).success).toBe(true);
        }
      }
    });
  });
}

describeBillingProviderConformance("local", createLocalBillingProvider);

describe("createLocalBillingProvider", () => {
  it("completes every checkout instantly", async () => {
    const provider = createLocalBillingProvider();
    expect(provider.id).toBe("local");
    expect(
      await provider.checkout({ teamId: "team-1", planId: "classified", term: "year" }),
    ).toEqual({ status: "complete" });
  });
});

function makeDeps(billing: BillingProvider = createLocalBillingProvider()) {
  let current = T0;
  const repos: Repos = createMemoryRepos();
  return {
    repos,
    billing,
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

async function withTeam(repos: Repos, ownerId = "u1"): Promise<string> {
  await repos.teams.create({
    id: `team-${ownerId}`,
    ownerId,
    name: "Velvet Static",
    createdAt: new Date(T0),
  });
  return `team-${ownerId}`;
}

function buy(deps: ReturnType<typeof makeDeps>, planId: PlanId, term: PlanTerm) {
  return subscribe(deps, { userId: "u1", planId, term });
}

describe("subscribe", () => {
  it("requires a team and never reaches the provider without one", async () => {
    const checkouts: unknown[] = [];
    const deps = makeDeps({
      id: "spy",
      async checkout(request) {
        checkouts.push(request);
        return { status: "complete" };
      },
    });
    await expect(buy(deps, "classified", "month")).rejects.toBeInstanceOf(NoTeamError);
    expect(checkouts).toEqual([]);
  });

  it("starts a first period from now and records the provider", async () => {
    const deps = makeDeps();
    const teamId = await withTeam(deps.repos);
    const { subscription, checkout } = await buy(deps, "classified", "month");
    expect(checkout).toEqual({ status: "complete" });
    const expected = {
      teamId,
      planId: "classified",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date(T0 + TERM_DAYS.month * DAY_MS),
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
    };
    expect(subscription).toEqual(expected);
    expect(await deps.repos.subscriptions.findByTeamId(teamId)).toEqual(expected);
    expect((await getEntitlement(deps, "u1", deps.now())).active).toBe(true);
  });

  it("sends the provider only the team, plan and term", async () => {
    const checkouts: unknown[] = [];
    const deps = makeDeps({
      id: "spy",
      async checkout(request) {
        checkouts.push(request);
        return { status: "complete" };
      },
    });
    const teamId = await withTeam(deps.repos);
    await buy(deps, "top_secret", "year");
    expect(checkouts).toEqual([{ teamId, planId: "top_secret", term: "year" }]);
  });

  it("extends an active subscription to the same plan from its current end", async () => {
    const deps = makeDeps();
    await withTeam(deps.repos);
    await buy(deps, "classified", "month");
    deps.advance(10 * DAY_MS);
    const { subscription } = await buy(deps, "classified", "year");
    expect(subscription).toMatchObject({
      planId: "classified",
      term: "year",
      currentPeriodEnd: new Date(T0 + (TERM_DAYS.month + TERM_DAYS.year) * DAY_MS),
      createdAt: new Date(T0),
      updatedAt: new Date(T0 + 10 * DAY_MS),
    });
  });

  it("replaces the period when the plan changes", async () => {
    const deps = makeDeps();
    await withTeam(deps.repos);
    await buy(deps, "classified", "year");
    deps.advance(5 * DAY_MS);
    const { subscription } = await buy(deps, "top_secret", "month");
    expect(subscription).toMatchObject({
      planId: "top_secret",
      term: "month",
      currentPeriodEnd: new Date(T0 + (5 + TERM_DAYS.month) * DAY_MS),
      createdAt: new Date(T0),
    });
  });

  it("starts a fresh period from now after the same plan expired", async () => {
    const deps = makeDeps();
    await withTeam(deps.repos);
    await buy(deps, "restricted", "month");
    // Exactly at the period end the plan is no longer active.
    deps.advance(TERM_DAYS.month * DAY_MS);
    const { subscription } = await buy(deps, "restricted", "month");
    expect(subscription?.currentPeriodEnd).toEqual(new Date(T0 + 2 * TERM_DAYS.month * DAY_MS));
    deps.advance(100 * DAY_MS);
    const later = await buy(deps, "restricted", "month");
    expect(later.subscription?.currentPeriodEnd).toEqual(
      new Date(deps.now().getTime() + TERM_DAYS.month * DAY_MS),
    );
  });

  it("subscribes only the caller's own team", async () => {
    const deps = makeDeps();
    await withTeam(deps.repos);
    const otherTeam = await withTeam(deps.repos, "u2");
    await buy(deps, "classified", "month");
    expect(await deps.repos.subscriptions.findByTeamId(otherTeam)).toBeNull();
  });

  describe("on a redirect", () => {
    const redirecting: BillingProvider = {
      id: "hosted",
      async checkout() {
        return { status: "redirect", url: "https://pay.example.test/session/1" };
      },
    };

    it("changes nothing and returns null without a subscription", async () => {
      const deps = makeDeps(redirecting);
      const teamId = await withTeam(deps.repos);
      expect(await buy(deps, "classified", "month")).toEqual({
        subscription: null,
        checkout: { status: "redirect", url: "https://pay.example.test/session/1" },
      });
      expect(await deps.repos.subscriptions.findByTeamId(teamId)).toBeNull();
    });

    it("returns the existing subscription unchanged", async () => {
      const deps = makeDeps();
      const teamId = await withTeam(deps.repos);
      const { subscription: before } = await buy(deps, "restricted", "month");
      const redirected = await subscribe(
        { ...deps, billing: redirecting },
        { userId: "u1", planId: "top_secret", term: "year" },
      );
      expect(redirected.subscription).toEqual(before);
      expect(await deps.repos.subscriptions.findByTeamId(teamId)).toEqual(before);
    });
  });

  it("propagates a provider failure without touching the subscription", async () => {
    const deps = makeDeps({
      id: "broken",
      async checkout() {
        throw new Error("provider unavailable");
      },
    });
    const teamId = await withTeam(deps.repos);
    await expect(buy(deps, "classified", "month")).rejects.toThrow("provider unavailable");
    expect(await deps.repos.subscriptions.findByTeamId(teamId)).toBeNull();
  });
});
