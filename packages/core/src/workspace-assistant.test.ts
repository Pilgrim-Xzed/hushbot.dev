import { describe, expect, it } from "vitest";
import type { BotLocks, ServiceDeps } from "./index.js";
import {
  createBot,
  createBotLocks,
  createMemoryRepos,
  ensureWorkspaceAssistant,
  isWorkspaceAssistant,
  SubscriptionRequiredError,
  workspaceAssistantId,
} from "./index.js";

const NOW = new Date("2026-10-07T10:00:00.000Z");
const OWNER = "sample-owner";

function deps(): ServiceDeps & { locks: BotLocks } {
  return { repos: createMemoryRepos(), now: () => new Date(NOW), locks: createBotLocks() };
}

async function addWorkspace(services: ServiceDeps, userId = OWNER) {
  await services.repos.teams.create({
    id: `team-${userId}`,
    ownerId: userId,
    name: "Sample workspace",
    createdAt: NOW,
  });
}

describe("workspace assistant", () => {
  it("prepares a reusable assistant without a plan and excludes it from the regular bot limit", async () => {
    const services = deps();
    await addWorkspace(services);
    const parent = await ensureWorkspaceAssistant(services, OWNER);
    await services.repos.subscriptions.save({
      teamId: `team-${OWNER}`,
      planId: "restricted",
      term: "month",
      provider: "local",
      currentPeriodEnd: new Date("2026-11-07T10:00:00.000Z"),
      createdAt: NOW,
      updatedAt: NOW,
    });
    const ordinary = await createBot(services, {
      userId: OWNER,
      name: "Hush",
      character: "hush",
      computerType: "container",
    });
    expect(parent).toEqual({
      id: workspaceAssistantId(OWNER),
      userId: OWNER,
      name: "Hush",
      description: "Your workspace assistant.",
      character: "hush",
      computerType: "container",
      createdAt: NOW,
    });
    expect(parent.id).not.toContain(OWNER);
    expect(parent.id).toMatch(/^[0-9a-f]{64}$/);
    expect(isWorkspaceAssistant(ordinary)).toBe(false);
    expect(isWorkspaceAssistant(parent)).toBe(true);
    expect(await ensureWorkspaceAssistant({ ...services, locks: createBotLocks() }, OWNER)).toEqual(
      parent,
    );
    expect(await services.repos.bots.listByUserId(OWNER)).toHaveLength(2);
  });

  it("isolates accounts and preserves the existing team prerequisite", async () => {
    const services = deps();
    await expect(ensureWorkspaceAssistant(services, OWNER)).rejects.toBeInstanceOf(
      SubscriptionRequiredError,
    );
    expect(await services.repos.bots.listAll()).toEqual([]);
    await addWorkspace(services);
    await addWorkspace(services, "other-owner");
    const first = await ensureWorkspaceAssistant(services, OWNER);
    const second = await ensureWorkspaceAssistant(services, "other-owner");
    expect(first.id).not.toBe(second.id);
    expect(await services.repos.bots.listByUserId(OWNER)).toEqual([first]);
    expect(await services.repos.bots.listByUserId("other-owner")).toEqual([second]);
  });

  it("serializes repeated requests in one process", async () => {
    const services = deps();
    await addWorkspace(services);
    const bots = services.repos.bots;
    let creates = 0;
    services.repos.bots = {
      ...bots,
      async create(bot) {
        creates += 1;
        await bots.create(bot);
      },
    };
    const results = await Promise.all(
      Array.from({ length: 8 }, () => ensureWorkspaceAssistant(services, OWNER)),
    );
    expect(results.every((bot) => bot.id === results[0]?.id)).toBe(true);
    expect(creates).toBe(1);
  });

  it("recovers the winning unique insert when independent process locks race", async () => {
    const services = deps();
    await addWorkspace(services);
    const bots = services.repos.bots;
    const inserted = new Set<string>();
    let attempts = 0;
    services.repos.bots = {
      ...bots,
      async create(bot) {
        attempts += 1;
        // Model the database's atomic primary-key constraint, not a process lock.
        if (inserted.has(bot.id)) throw new Error("Unique key conflict");
        inserted.add(bot.id);
        await bots.create(bot);
      },
    };
    const [first, second] = await Promise.all([
      ensureWorkspaceAssistant(services, OWNER),
      ensureWorkspaceAssistant({ ...services, locks: createBotLocks() }, OWNER),
    ]);
    expect(attempts).toBe(2);
    expect(first).toEqual(second);
    expect(await bots.listByUserId(OWNER)).toEqual([first]);
  });

  it("does not swallow a failed write or a mismatched owner's winning record", async () => {
    const services = deps();
    await addWorkspace(services);
    const bots = services.repos.bots;
    const writeError = new Error("Storage unavailable");
    services.repos.bots = {
      ...bots,
      async create() {
        throw writeError;
      },
    };
    await expect(ensureWorkspaceAssistant(services, OWNER)).rejects.toBe(writeError);
    services.repos.bots = {
      ...bots,
      async create(bot) {
        await bots.create({ ...bot, userId: "other-owner" });
        throw writeError;
      },
    };
    await expect(ensureWorkspaceAssistant(services, OWNER)).rejects.toBe(writeError);
    await expect(ensureWorkspaceAssistant(services, OWNER)).rejects.toThrow(
      "Workspace assistant unavailable",
    );
  });

  it("preserves the original write failure if recovery cannot read storage", async () => {
    const services = deps();
    await addWorkspace(services);
    const bots = services.repos.bots;
    const writeError = new Error("Write unavailable");
    let reads = 0;
    services.repos.bots = {
      ...bots,
      async findById() {
        reads += 1;
        if (reads > 1) throw new Error("Read unavailable");
        return null;
      },
      async create() {
        throw writeError;
      },
    };
    await expect(ensureWorkspaceAssistant(services, OWNER)).rejects.toBe(writeError);
  });
});
