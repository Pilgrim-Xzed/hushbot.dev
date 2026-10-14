import { X_LINK_POST_MILLICENTS, X_POST_MILLICENTS, xThreadMillicents } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { MarketingAutopilot, MarketingItem, StandingGrant } from "./domain.js";
import { MarketingAutopilotConflictError } from "./errors.js";
import { createTestItemRepo } from "./jobs/test-support.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos, MemoryCheckViolationError } from "./memory.js";
import type { MarketingItemRepo } from "./repos.js";

const NOW = new Date("2026-10-12T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offset: number) => new Date(NOW.getTime() + offset);

let seq = 0;
function item(over: Partial<MarketingItem> = {}): MarketingItem {
  seq += 1;
  const body = over.body ?? "Fictional copy from Example Co.";
  return {
    id: `item-${seq}`,
    botId: "bot-1",
    kind: "post",
    channel: "x",
    status: "published",
    path: "api",
    destinationId: "conn-1:account",
    title: "t",
    body,
    bodyHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: at(-DAY),
    updatedAt: at(-DAY),
    ...over,
  };
}

function mandate(over: Partial<StandingGrant> = {}): StandingGrant {
  return {
    id: "mandate-1",
    botId: "bot-1",
    scope: "x_posts",
    destinationId: "conn-1:account",
    cap: 2,
    expiresAt: at(30 * DAY),
    createdAt: NOW,
    revokedAt: null,
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
    ...over,
  };
}

for (const [name, make] of [
  ["memory", () => createMemoryRepos().marketingItems],
  ["test fake", createTestItemRepo],
] as const satisfies readonly (readonly [string, () => MarketingItemRepo])[]) {
  describe(`${name} marketing items: autopilot reads`, () => {
    it("counts only owner-sent X posts and CMS articles that went out toward the first-post rule", async () => {
      const repo = make();
      // Proposals, autopilot-only sends, other kinds and other bots never count.
      await repo.create(item({ status: "proposed", approvedAt: NOW }));
      await repo.create(item({ grantId: "mandate-1" }));
      await repo.create(item({ kind: "comment", channel: "reddit", approvedAt: NOW }));
      await repo.create(item({ botId: "bot-2", approvedAt: NOW }));
      await repo.create(item({ status: "authorized", approvedAt: NOW }));
      await repo.create(item({ channel: "linkedin", approvedAt: NOW }));
      expect(await repo.hasOwnerPublished("bot-1", "x")).toBe(false);
      expect(await repo.hasOwnerPublished("bot-1", "linkedin")).toBe(false);
      // A Feed approval that went out counts; so does a card's, even once removed.
      await repo.create(item({ approvedAt: NOW }));
      expect(await repo.hasOwnerPublished("bot-1", "x")).toBe(true);
      expect(await repo.hasOwnerPublished("bot-1", "cms")).toBe(false);
      await repo.create(item({ kind: "article", channel: "cms", status: "removed", blockId: "b" }));
      expect(await repo.hasOwnerPublished("bot-1", "cms")).toBe(true);
      expect(await repo.hasOwnerPublished("bot-2", "cms")).toBe(false);
    });

    it("sums autopilot fees in the window, with X reservations, never the owner's spend", async () => {
      const repo = make();
      const since = at(-30 * DAY);
      expect(await repo.autopilotSpentMillicents("bot-1", "x", since)).toBe(0);
      const linked = "Read the tide table at https://example.com/tides today.";
      // Charged under a mandate inside the window, and one before it.
      await repo.create(
        item({ grantId: "m", publishedAt: at(-HOUR), chargedMillicents: X_POST_MILLICENTS }),
      );
      await repo.create(item({ grantId: "m", publishedAt: at(-31 * DAY), chargedMillicents: 9 }));
      // The owner's approvals and other channels or bots are not autopilot's.
      await repo.create(
        item({ grantId: "m", approvedAt: NOW, publishedAt: NOW, chargedMillicents: 7 }),
      );
      await repo.create(item({ publishedAt: NOW, chargedMillicents: 11 }));
      await repo.create(
        item({ botId: "bot-2", grantId: "m", publishedAt: NOW, chargedMillicents: 13 }),
      );
      // Reserved: queued to go out, whenever created, and a send that may have posted.
      await repo.create(
        item({ grantId: "m", status: "scheduled", body: linked, createdAt: at(-40 * DAY) }),
      );
      await repo.create(
        item({ grantId: "m", status: "failed", failure: "network", updatedAt: at(-HOUR) }),
      );
      // Being sent: no receipt to charge yet, so it still holds its price (a thread's every post).
      const thread = Array.from(
        { length: 3 },
        (_, n) => `${n + 1}/ ${"Fictional tide note. ".repeat(12)}`,
      ).join("\n\n");
      await repo.create(item({ grantId: "m", status: "delivering", body: thread }));
      expect(xThreadMillicents(thread)).toBe(3 * X_POST_MILLICENTS);
      // Not reserved: a network failure before the window, a refusal, a scheduled owner approval.
      await repo.create(
        item({ grantId: "m", status: "failed", failure: "network", updatedAt: at(-31 * DAY) }),
      );
      await repo.create(item({ grantId: "m", status: "failed", failure: "provider" }));
      await repo.create(item({ grantId: "m", status: "scheduled", approvedAt: NOW }));
      expect(xThreadMillicents(linked)).toBe(X_LINK_POST_MILLICENTS);
      expect(await repo.autopilotSpentMillicents("bot-1", "x", since)).toBe(
        X_POST_MILLICENTS + X_LINK_POST_MILLICENTS + X_POST_MILLICENTS + 3 * X_POST_MILLICENTS,
      );
      // Articles carry no per-post price: only what was charged counts.
      await repo.create(
        item({ kind: "article", channel: "cms", grantId: "m", status: "scheduled" }),
      );
      expect(await repo.autopilotSpentMillicents("bot-1", "cms", since)).toBe(0);
    });

    it("filters a bot's items by destination, and copies thread parts", async () => {
      const repo = make();
      await repo.create(item({ id: "here", remoteId: "1", remoteParts: ["2", "3"] }));
      await repo.create(item({ id: "there", destinationId: "conn-2:account" }));
      const listed = await repo.listByBot("bot-1", { destinationId: "conn-1:account" });
      expect(listed.map((each) => each.id)).toEqual(["here"]);
      listed[0]?.remoteParts?.push("4");
      expect((await repo.findById("here"))?.remoteParts).toEqual(["2", "3"]);
    });
  });
}

describe("memory standing grants: targeted writes", () => {
  it("pauses and resumes only an unrevoked grant, touching nothing else", async () => {
    const repos = createMemoryRepos();
    await repos.standingGrants.create(mandate());
    expect(await repos.standingGrants.pause("bot-1", "mandate-1", NOW, "rate_limit")).toBe(true);
    expect(await repos.standingGrants.findById("bot-1", "mandate-1")).toEqual(
      mandate({ pausedAt: NOW, pauseReason: "rate_limit" }),
    );
    // Another bot's id or an unknown one is never written.
    expect(await repos.standingGrants.pause("bot-2", "mandate-1", null, null)).toBe(false);
    expect(await repos.standingGrants.pause("bot-1", "missing", null, null)).toBe(false);
    expect(await repos.standingGrants.pause("bot-1", "mandate-1", null, null)).toBe(true);
    // Resumed, the grant reads exactly as it was created.
    expect(await repos.standingGrants.findById("bot-1", "mandate-1")).toEqual(mandate());
    expect(await repos.standingGrants.findById("bot-1", "mandate-1")).not.toHaveProperty(
      "pausedAt",
    );
  });

  it("revokes once; a stale pause after it leaves the mandate revoked", async () => {
    const repos = createMemoryRepos();
    await repos.standingGrants.create(mandate());
    await repos.standingGrants.pause("bot-1", "mandate-1", NOW, "spend");
    expect(await repos.standingGrants.revoke("bot-1", "mandate-1", at(HOUR))).toBe(true);
    expect(await repos.standingGrants.revoke("bot-1", "mandate-1", at(2 * HOUR), "stops")).toBe(
      false,
    );
    expect(await repos.standingGrants.pause("bot-1", "mandate-1", null, null)).toBe(false);
    expect(await repos.standingGrants.findById("bot-1", "mandate-1")).toEqual(
      mandate({ pausedAt: NOW, pauseReason: "spend", revokedAt: at(HOUR) }),
    );
    // Three Stops end a mandate with their reason.
    await repos.standingGrants.create(mandate({ id: "mandate-2" }));
    expect(await repos.standingGrants.revoke("bot-1", "mandate-2", NOW, "stops")).toBe(true);
    expect(await repos.standingGrants.findById("bot-1", "mandate-2")).toMatchObject({
      revokedAt: NOW,
      pauseReason: "stops",
    });
    expect(await repos.standingGrants.revoke("bot-2", "mandate-2", NOW)).toBe(false);
  });
});

describe("memory store: the database's autopilot checks", () => {
  const card = (over: Partial<StandingGrant> = {}): StandingGrant => ({
    id: "card-1",
    botId: "bot-1",
    scope: "cms_drafts",
    destinationId: "conn-2:blog",
    cap: 3,
    expiresAt: at(7 * DAY),
    createdAt: NOW,
    revokedAt: null,
    ...over,
  });

  it("refuses an item write Postgres would refuse, naming only the check", async () => {
    const repos = createMemoryRepos();
    const proposed = item({ status: "proposed", needs: "first_post" });
    await repos.marketingItems.create(proposed);
    const refused = [
      // A hold code off proposed, or one no item carries.
      { ...proposed, status: "authorized" as const },
      { ...proposed, needs: "no_mandate" as unknown as MarketingItem["needs"] },
      // A negative charge; reply ids off X or past a thread's worth.
      { ...proposed, needs: undefined, chargedMillicents: -1 },
      { ...proposed, needs: undefined, channel: "linkedin" as const, remoteParts: ["2"] },
      { ...proposed, needs: undefined, remoteParts: ["2", "3", "4", "5", "6", "7"] },
    ];
    for (const write of refused) {
      await expect(repos.marketingItems.update(write)).rejects.toThrow(MemoryCheckViolationError);
    }
    expect(await repos.marketingItems.findById(proposed.id)).toEqual(proposed);
    const { needs: _held, ...moved } = proposed;
    await expect(
      repos.marketingItems.update({ ...moved, status: "authorized", remoteParts: [] }),
    ).resolves.toMatchObject({ status: "authorized", version: 2 });
  });

  it("refuses a card grant with autopilot fields and a mandate missing what it needs", async () => {
    const repos = createMemoryRepos();
    for (const grant of [
      card({ holdMinutes: 60 }),
      card({ consentVersion: 1 }),
      card({ pauseReason: "spend" }),
      mandate({ holdMinutes: undefined }),
      mandate({ minGapMinutes: 10_081 }),
      mandate({ consentVersion: undefined }),
      mandate({ feeCapMillicents: undefined }),
      mandate({ scope: "cms_publish", destinationId: "conn-2:blog" }),
      mandate({ pauseReason: "tired" as StandingGrant["pauseReason"] }),
    ]) {
      await expect(repos.standingGrants.create(grant)).rejects.toThrow(MemoryCheckViolationError);
    }
    expect(await repos.standingGrants.listByBot("bot-1")).toEqual([]);
    await repos.standingGrants.create(card());
    await repos.standingGrants.create(mandate());
    const { feeCapMillicents: _x, ...articles } = mandate({
      id: "mandate-2",
      scope: "cms_publish",
    });
    await repos.standingGrants.create(articles);
    // A card grant is never paused or ended by Stops.
    await expect(repos.standingGrants.pause("bot-1", "card-1", NOW, "refused")).rejects.toThrow(
      MemoryCheckViolationError,
    );
    await expect(repos.standingGrants.revoke("bot-1", "card-1", NOW, "stops")).rejects.toThrow(
      MemoryCheckViolationError,
    );
    expect(await repos.standingGrants.findById("bot-1", "card-1")).toEqual(card());
    expect(await repos.standingGrants.revoke("bot-1", "card-1", NOW)).toBe(true);
  });
});

describe("memory autopilot settings", () => {
  const row = (over: Partial<MarketingAutopilot> = {}): MarketingAutopilot => ({
    botId: "bot-1",
    pausedAt: null,
    workPausedAt: null,
    quietFrom: 1260,
    quietTo: 480,
    discloseAi: false,
    version: 7,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });

  it("creates with null at version 1 and saves only at the stored version", async () => {
    const repos = createMemoryRepos();
    expect(await repos.marketingAutopilot.find("bot-1")).toBeNull();
    const created = await repos.marketingAutopilot.save(row(), null);
    expect(created).toEqual(row({ version: 1 }));
    await expect(repos.marketingAutopilot.save(row(), null)).rejects.toThrow(
      MarketingAutopilotConflictError,
    );
    const later = at(HOUR);
    const saved = await repos.marketingAutopilot.save(
      row({ discloseAi: true, createdAt: later, updatedAt: later }),
      1,
    );
    // The first createdAt stays; the version is the store's, whatever the row said.
    expect(saved).toEqual(row({ discloseAi: true, version: 2, updatedAt: later }));
    await expect(repos.marketingAutopilot.save(row({ pausedAt: NOW }), 1)).rejects.toThrow(
      MarketingAutopilotConflictError,
    );
    await expect(repos.marketingAutopilot.save(row({ botId: "bot-2" }), 1)).rejects.toThrow(
      MarketingAutopilotConflictError,
    );
    expect(await repos.marketingAutopilot.find("bot-1")).toEqual(saved);
    // Copies: a caller's change never reaches the store.
    saved.quietFrom = 0;
    expect((await repos.marketingAutopilot.find("bot-1"))?.quietFrom).toBe(1260);
  });
});
