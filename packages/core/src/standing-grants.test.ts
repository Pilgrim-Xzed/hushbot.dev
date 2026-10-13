import { describe, expect, it } from "vitest";
import type { ConnectionDeps } from "./connections.js";
import { beginConnection, completeConnection, revokeConnection } from "./connections.js";
import type { Connection, MarketingItem, StandingGrant } from "./domain.js";
import { createTestProviders } from "./integrations/test-support.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { createMemoryVault } from "./secret-vault.js";
import { revokeStandingGrantsForBot, useStandingGrant } from "./standing-grants.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const OWNER = { userId: "u1", botId: "bot-1" };

async function context() {
  const clock = { now: NOW };
  const now = () => clock.now;
  const vault = createMemoryVault();
  const repos = createMemoryRepos();
  const providers = createTestProviders({ vault, now });
  const deps: ConnectionDeps = {
    repos,
    now,
    locks: createBotLocks(),
    vault,
    providers: providers.registry,
    stateKey: "test-state-key-0123456789abcdef",
  };
  await repos.bots.create({
    id: "bot-1",
    userId: "u1",
    name: "bot-1",
    description: "",
    character: "hush",
    createdAt: NOW,
  });
  const begun = await beginConnection(deps, { ...OWNER, provider: "fake" });
  const url = new URL(begun.authorizeUrl);
  const { connection } = await completeConnection(deps, {
    provider: "fake",
    state: url.searchParams.get("state") ?? "",
    code: url.searchParams.get("code") ?? "",
  });
  return { deps, clock, repos, connection, blog: `${connection.id}:blog` };
}

function grant(over: Partial<StandingGrant> & Pick<StandingGrant, "destinationId">): StandingGrant {
  return {
    id: `grant-${over.destinationId}-${over.createdAt?.getTime() ?? NOW.getTime()}`,
    botId: "bot-1",
    scope: "cms_drafts",
    cap: 2,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
    createdAt: NOW,
    revokedAt: null,
    ...over,
  };
}

let itemSeq = 0;
function item(over: Partial<MarketingItem> = {}): MarketingItem {
  itemSeq += 1;
  const body = "Fictional draft copy.";
  return {
    id: `item-${itemSeq}`,
    botId: "bot-1",
    kind: "article",
    channel: "cms",
    status: "draft",
    path: "api",
    title: "Draft",
    body,
    bodyHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const target = (destinationId: string) => ({
  botId: "bot-1",
  scope: "cms_drafts" as const,
  destinationId,
});

describe("useStandingGrant", () => {
  it("runs work under the newest live grant and reports the outcome", async () => {
    const { deps, repos, blog } = await context();
    await expect(useStandingGrant(deps, target(blog), async () => "x")).resolves.toEqual({
      status: "none",
    });
    const older = grant({ destinationId: blog, cap: 1 });
    const newer = grant({ destinationId: blog, cap: 5, createdAt: new Date(NOW.getTime() + 1) });
    await repos.standingGrants.create(older);
    await repos.standingGrants.create(newer);
    const used = await useStandingGrant(deps, target(blog), async (chosen) => {
      await repos.marketingItems.create(item({ destinationId: blog, grantId: chosen.id }));
      return chosen.id;
    });
    expect(used).toEqual({ status: "used", grant: newer, value: newer.id });
  });

  it("stops at the day's cap, counting only today's items made under the grant", async () => {
    const { deps, repos, blog, clock } = await context();
    const live = grant({ destinationId: blog, cap: 2 });
    await repos.standingGrants.create(live);
    await repos.marketingItems.create(item({ destinationId: blog, blockId: "card-1" }));
    // The owner's Feed approval at the destination uses no grant slot.
    await repos.marketingItems.create(item({ destinationId: blog, approvedAt: NOW }));
    await repos.marketingItems.create(item({ destinationId: "other:blog", grantId: "other" }));
    await repos.marketingItems.create(
      item({ destinationId: blog, grantId: live.id, createdAt: new Date(NOW.getTime() - DAY) }),
    );
    await repos.marketingItems.create(item({ destinationId: blog, grantId: live.id }));
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toMatchObject({
      status: "used",
    });
    await repos.marketingItems.create(item({ destinationId: blog, grantId: live.id }));
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toEqual({
      status: "capped",
      grant: live,
    });
    // A new UTC day opens the cap again.
    clock.now = new Date(NOW.getTime() + DAY);
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toMatchObject({
      status: "used",
    });
  });

  it("ignores expired and revoked grants, the wrong scope, and a destination no longer connected", async () => {
    const { deps, repos, blog, connection, clock } = await context();
    await repos.standingGrants.create(
      grant({ destinationId: blog, revokedAt: NOW, createdAt: new Date(NOW.getTime() - 2) }),
    );
    await repos.standingGrants.create(
      grant({ destinationId: blog, expiresAt: NOW, createdAt: new Date(NOW.getTime() - 1) }),
    );
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toEqual({
      status: "none",
    });
    const live = grant({ destinationId: blog });
    await repos.standingGrants.create(live);
    await expect(
      useStandingGrant(deps, { ...target(blog), scope: "repo_prs" }, async () => 1),
    ).resolves.toEqual({ status: "none" });
    const row = (await repos.connections.findById("bot-1", connection.id)) as Connection;
    await repos.connections.update({ ...row, status: "expired" });
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toEqual({
      status: "disconnected",
      grant: live,
    });
    clock.now = new Date(NOW.getTime() + 31 * DAY);
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toEqual({
      status: "none",
    });
  });

  it("serialises uses, so two runs cannot both take the last slot", async () => {
    const { deps, repos, blog } = await context();
    await repos.standingGrants.create(grant({ destinationId: blog, cap: 1 }));
    const work = async (chosen: StandingGrant) => {
      await repos.marketingItems.create(item({ destinationId: blog, grantId: chosen.id }));
      return true;
    };
    const results = await Promise.all([
      useStandingGrant(deps, target(blog), work),
      useStandingGrant(deps, target(blog), work),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["capped", "used"]);
  });

  it("ends with the connection: a revoke leaves no live grant", async () => {
    const { deps, repos, blog, connection } = await context();
    await repos.standingGrants.create(grant({ destinationId: blog }));
    await revokeConnection(deps, { ...OWNER, id: connection.id });
    await expect(useStandingGrant(deps, target(blog), async () => 1)).resolves.toEqual({
      status: "none",
    });
  });
});

describe("revokeStandingGrantsForBot", () => {
  it("ends every live grant of the bot and counts them", async () => {
    const { deps, repos, blog } = await context();
    await repos.standingGrants.create(grant({ destinationId: blog }));
    await repos.standingGrants.create(grant({ destinationId: "other:blog" }));
    await repos.standingGrants.create(grant({ destinationId: "gone:blog", revokedAt: NOW }));
    await expect(revokeStandingGrantsForBot(deps, "bot-1")).resolves.toBe(2);
    const grants = await repos.standingGrants.listByBot("bot-1");
    expect(grants.every((each) => each.revokedAt !== null)).toBe(true);
    await expect(revokeStandingGrantsForBot(deps, "bot-1")).resolves.toBe(0);
  });
});
