import type { BotComputerType } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { GatedAction } from "./entitlements.js";
import {
  getEntitlement,
  isSubscriptionActive,
  requireEntitlement,
  SubscriptionRequiredError,
  toWireSubscription,
} from "./entitlements.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";
import { workspaceAssistantId } from "./workspace-assistant-identity.js";

const T0 = new Date("2026-03-01T00:00:00.000Z");
const END = new Date("2026-03-31T00:00:00.000Z");

function makeDeps(at = T0): { repos: Repos; now: () => Date; at: (date: Date) => void } {
  let current = at;
  return {
    repos: createMemoryRepos(),
    now: () => current,
    at: (date) => {
      current = date;
    },
  };
}

async function withTeam(repos: Repos, userId = "u1"): Promise<string> {
  await repos.teams.create({
    id: `t-${userId}`,
    ownerId: userId,
    name: "Blind Spot",
    createdAt: T0,
  });
  return `t-${userId}`;
}

async function withPlan(
  repos: Repos,
  planId: "restricted" | "classified" | "top_secret",
  userId = "u1",
): Promise<void> {
  const teamId = await withTeam(repos, userId);
  await repos.subscriptions.save({
    teamId,
    planId,
    term: "month",
    provider: "local",
    currentPeriodEnd: END,
    createdAt: T0,
    updatedAt: T0,
  });
}

async function addBots(
  repos: Repos,
  count: number,
  userId = "u1",
  computerType: BotComputerType = "cloud",
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await repos.bots.create({
      id: `${userId}-${computerType}-b${index}`,
      userId,
      name: `bot ${index}`,
      description: "",
      character: "hush",
      computerType,
      createdAt: T0,
    });
  }
}

async function reasonFor(
  deps: ReturnType<typeof makeDeps>,
  action: GatedAction,
): Promise<string | null> {
  try {
    await requireEntitlement(deps, "u1", action);
    return null;
  } catch (error) {
    if (error instanceof SubscriptionRequiredError) return error.reason;
    throw error;
  }
}

const ALL_ACTIONS: GatedAction[] = [
  { kind: "create_bot", computerType: "cloud" },
  { kind: "send", computerType: "cloud" },
  { kind: "start_computer", computerType: "confidential" },
];

/** Container computers have the same active-subscription prerequisite. */
const CONTAINER_ACTIONS: GatedAction[] = [
  { kind: "create_bot", computerType: "container" },
  { kind: "send", computerType: "container" },
  { kind: "start_computer", computerType: "container" },
];

describe("getEntitlement", () => {
  it("reports nothing without a team", async () => {
    const deps = makeDeps();
    expect(await getEntitlement(deps, "u1", T0)).toEqual({
      team: null,
      subscription: null,
      plan: null,
      active: false,
    });
  });

  it("reports the team without a subscription", async () => {
    const deps = makeDeps();
    await withTeam(deps.repos);
    const entitlement = await getEntitlement(deps, "u1", T0);
    expect(entitlement.team?.id).toBe("t-u1");
    expect(entitlement).toMatchObject({ subscription: null, plan: null, active: false });
  });

  it("resolves the plan and is active strictly before the period end", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "classified");
    const before = await getEntitlement(deps, "u1", new Date(END.getTime() - 1));
    expect(before.plan?.id).toBe("classified");
    expect(before.active).toBe(true);
    expect((await getEntitlement(deps, "u1", END)).active).toBe(false);
  });

  it("is scoped to the user's own team", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "top_secret", "someone-else");
    expect((await getEntitlement(deps, "u1", T0)).team).toBeNull();
  });
});

describe("requireEntitlement", () => {
  it("refuses every action without a team, then without a subscription", async () => {
    const deps = makeDeps();
    for (const action of ALL_ACTIONS) expect(await reasonFor(deps, action)).toBe("no_team");
    await withTeam(deps.repos);
    for (const action of ALL_ACTIONS) {
      expect(await reasonFor(deps, action)).toBe("no_subscription");
    }
  });

  it("allows every action on an active plan", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "top_secret");
    for (const action of ALL_ACTIONS) expect(await reasonFor(deps, action)).toBeNull();
  });

  it("refuses every action from the period end on", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "top_secret");
    deps.at(new Date(END.getTime() - 1));
    for (const action of ALL_ACTIONS) expect(await reasonFor(deps, action)).toBeNull();
    deps.at(END);
    for (const action of ALL_ACTIONS) expect(await reasonFor(deps, action)).toBe("expired");
  });

  it("reports expiry before the bot limit or computer type", async () => {
    const deps = makeDeps(END);
    await withPlan(deps.repos, "restricted");
    await addBots(deps.repos, 5);
    expect(await reasonFor(deps, { kind: "create_bot", computerType: "confidential" })).toBe(
      "expired",
    );
  });

  it("holds each plan's bot limit", async () => {
    for (const [planId, maxBots] of [
      ["restricted", 1],
      ["classified", 5],
      ["top_secret", 20],
    ] as const) {
      const deps = makeDeps();
      await withPlan(deps.repos, planId);
      await addBots(deps.repos, maxBots - 1);
      const create: GatedAction = { kind: "create_bot", computerType: "cloud" };
      expect(await reasonFor(deps, create)).toBeNull();
      await addBots(deps.repos, 1, "u1-extra");
      expect(await reasonFor(deps, create)).toBeNull();
      await deps.repos.bots.create({
        id: "last",
        userId: "u1",
        name: "last",
        description: "",
        character: "hush",
        computerType: "cloud",
        createdAt: T0,
      });
      expect(await reasonFor(deps, create)).toBe("bot_limit");
      // The limit gates creation only: sending and starting stay allowed.
      expect(await reasonFor(deps, { kind: "send", computerType: "cloud" })).toBeNull();
      expect(await reasonFor(deps, { kind: "start_computer", computerType: "cloud" })).toBeNull();
    }
  });

  it("holds the plan's computer types", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "restricted");
    expect(await reasonFor(deps, { kind: "create_bot", computerType: "cloud" })).toBeNull();
    for (const kind of ["create_bot", "send", "start_computer"] as const) {
      expect(await reasonFor(deps, { kind, computerType: "confidential" })).toBe("computer_type");
    }
    // Restricted explicitly includes cloud and Local container computers.
    expect(await reasonFor(deps, { kind: "create_bot", computerType: "container" })).toBeNull();
  });

  it("requires a subscription for every Local container action", async () => {
    const deps = makeDeps();
    for (const action of CONTAINER_ACTIONS) expect(await reasonFor(deps, action)).toBe("no_team");
    await withTeam(deps.repos);
    for (const action of CONTAINER_ACTIONS) {
      expect(await reasonFor(deps, action)).toBe("no_subscription");
    }
  });

  it("blocks every Local container action when the plan expires", async () => {
    const deps = makeDeps(END);
    await withPlan(deps.repos, "classified");
    for (const action of [...CONTAINER_ACTIONS, ...ALL_ACTIONS]) {
      expect(await reasonFor(deps, action)).toBe("expired");
    }
  });

  it("counts all regular bots but excludes the canonical workspace assistant", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "restricted");
    await deps.repos.bots.create({
      id: workspaceAssistantId("u1"),
      userId: "u1",
      name: "Hush",
      description: "",
      character: "hush",
      computerType: "container",
      createdAt: T0,
    });
    const cloud: GatedAction = { kind: "create_bot", computerType: "cloud" };
    expect(await reasonFor(deps, cloud)).toBeNull();
    await deps.repos.bots.create({
      id: "regular-hush",
      userId: "u1",
      name: "Hush",
      description: "",
      character: "hush",
      computerType: "container",
      createdAt: T0,
    });
    expect(await reasonFor(deps, cloud)).toBe("bot_limit");
    expect(await reasonFor(deps, { kind: "create_bot", computerType: "container" })).toBe(
      "bot_limit",
    );
  });

  it("checks the bot limit before the computer type", async () => {
    const deps = makeDeps();
    await withPlan(deps.repos, "restricted");
    await addBots(deps.repos, 1);
    expect(await reasonFor(deps, { kind: "create_bot", computerType: "confidential" })).toBe(
      "bot_limit",
    );
  });

  it("carries a fixed message that never names the user or team", () => {
    const error = new SubscriptionRequiredError("no_team");
    expect(error.message).toBe("Subscription required");
    expect(error.name).toBe("SubscriptionRequiredError");
    expect(error.reason).toBe("no_team");
  });
});

describe("toWireSubscription", () => {
  const subscription = {
    teamId: "t1",
    planId: "classified" as const,
    term: "year" as const,
    provider: "local",
    currentPeriodEnd: END,
    createdAt: T0,
    updatedAt: T0,
  };

  it("computes status from now and drops the team and provider", () => {
    expect(toWireSubscription(subscription, T0)).toEqual({
      planId: "classified",
      term: "year",
      status: "active",
      currentPeriodEnd: END.toISOString(),
    });
    expect(toWireSubscription(subscription, END).status).toBe("expired");
    expect(isSubscriptionActive(subscription, new Date(END.getTime() - 1))).toBe(true);
    expect(isSubscriptionActive(subscription, END)).toBe(false);
  });
});
