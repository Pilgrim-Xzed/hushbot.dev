import { describe, expect, it } from "vitest";
import type { Connection, MarketingItem, StandingGrant } from "./domain.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { ConnectionConflictError } from "./repos.js";
import type { SecretRecord } from "./secret-vault.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;

function connection(over: Partial<Connection> = {}): Connection {
  return {
    id: "c1",
    botId: "bot-1",
    userId: "u1",
    provider: "fake",
    kind: "oauth",
    status: "pending",
    scopes: [],
    destinations: [],
    stateHash: "a".repeat(64),
    pkceVerifierSecretId: "pkce-1",
    lastVerifiedAt: null,
    revokedAt: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function grant(over: Partial<StandingGrant> = {}): StandingGrant {
  return {
    id: "g1",
    botId: "bot-1",
    scope: "cms_drafts",
    destinationId: "c1:blog",
    cap: 3,
    expiresAt: new Date(NOW.getTime() + 10 * DAY),
    createdAt: NOW,
    revokedAt: null,
    ...over,
  };
}

let seq = 0;
function item(over: Partial<MarketingItem> = {}): MarketingItem {
  seq += 1;
  const body = "Fictional copy.";
  return {
    id: `item-${seq}`,
    botId: "bot-1",
    kind: "article",
    channel: "cms",
    status: "draft",
    path: "api",
    title: "t",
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

describe("memory connections repo", () => {
  it("creates once, scopes finds to the bot, and orders lists by creation", async () => {
    const repos = createMemoryRepos();
    await repos.connections.create(connection());
    await expect(repos.connections.create(connection())).rejects.toThrow(
      "Connection already exists",
    );
    await repos.connections.create(
      connection({ id: "c0", createdAt: new Date(NOW.getTime() - 1), stateHash: "b".repeat(64) }),
    );
    await repos.connections.create(
      connection({ id: "c2", botId: "bot-2", userId: "u1", stateHash: "c".repeat(64) }),
    );
    await repos.connections.create(
      connection({ id: "c3", botId: "bot-3", userId: "u2", stateHash: "d".repeat(64) }),
    );
    expect((await repos.connections.findById("bot-1", "c1"))?.id).toBe("c1");
    await expect(repos.connections.findById("bot-2", "c1")).resolves.toBeNull();
    expect((await repos.connections.listByBot("bot-1")).map((each) => each.id)).toEqual([
      "c0",
      "c1",
    ]);
    expect((await repos.connections.listByUser("u1")).map((each) => each.id)).toEqual([
      "c0",
      "c1",
      "c2",
    ]);
  });

  it("finds a pending row by its state hash only", async () => {
    const repos = createMemoryRepos();
    await repos.connections.create(connection());
    expect((await repos.connections.findByStateHash("a".repeat(64)))?.id).toBe("c1");
    await expect(repos.connections.findByStateHash("z".repeat(64))).resolves.toBeNull();
    const stored = await repos.connections.findById("bot-1", "c1");
    await repos.connections.update({ ...(stored as Connection), status: "connected" });
    await expect(repos.connections.findByStateHash("a".repeat(64))).resolves.toBeNull();
  });

  it("updates by compare-and-set, clearing absent optional columns and keeping the owner", async () => {
    const repos = createMemoryRepos();
    await repos.connections.create(connection());
    const { stateHash: _state, pkceVerifierSecretId: _pkce, ...rest } = connection();
    const stored = await repos.connections.update({
      ...rest,
      status: "connected",
      secretId: "s1",
      userId: "u9",
      createdAt: new Date(0),
      scopes: ["read"],
      destinations: [
        { id: "c1:blog", connectionId: "c1", provider: "fake", kind: "cms", name: "Blog" },
      ],
    });
    expect(stored.version).toBe(2);
    expect(stored.userId).toBe("u1");
    expect(stored.createdAt).toEqual(NOW);
    expect(stored.stateHash).toBeUndefined();
    expect(stored.pkceVerifierSecretId).toBeUndefined();
    expect(stored).toEqual(await repos.connections.findById("bot-1", "c1"));
    // A stale version, another bot and a missing row all conflict.
    await expect(repos.connections.update({ ...stored, version: 1 })).rejects.toThrow(
      ConnectionConflictError,
    );
    await expect(repos.connections.update({ ...stored, botId: "bot-2" })).rejects.toThrow(
      ConnectionConflictError,
    );
    await expect(repos.connections.update({ ...stored, id: "nope" })).rejects.toThrow(
      ConnectionConflictError,
    );
    // Copies: a caller's later mutation never reaches the store.
    stored.scopes.push("write");
    stored.destinations[0]!.name = "Changed";
    const again = await repos.connections.findById("bot-1", "c1");
    expect(again?.scopes).toEqual(["read"]);
    expect(again?.destinations[0]?.name).toBe("Blog");
  });
});

describe("memory secrets repo", () => {
  it("stores copies of the bytes and ignores updates and deletes of missing records", async () => {
    const repos = createMemoryRepos();
    const record: SecretRecord = {
      id: "s1",
      keyId: "k1",
      ciphertext: new Uint8Array([1, 2, 3]),
      nonce: new Uint8Array([9]),
      createdAt: NOW,
    };
    await repos.secrets.create(record);
    await expect(repos.secrets.create(record)).rejects.toThrow("Secret already exists");
    record.ciphertext[0] = 7;
    const found = await repos.secrets.findById("s1");
    expect(found?.ciphertext).toEqual(new Uint8Array([1, 2, 3]));
    await repos.secrets.update({ ...record, keyId: "k2", ciphertext: new Uint8Array([4]) });
    expect((await repos.secrets.findById("s1"))?.keyId).toBe("k2");
    await repos.secrets.update({ ...record, id: "nope" });
    await expect(repos.secrets.findById("nope")).resolves.toBeNull();
    await repos.secrets.delete("s1");
    await repos.secrets.delete("s1");
    await expect(repos.secrets.findById("s1")).resolves.toBeNull();
  });
});

describe("memory standing grants repo", () => {
  it("lists newest first, scopes finds and updates to the bot", async () => {
    const repos = createMemoryRepos();
    await repos.standingGrants.create(grant());
    await expect(repos.standingGrants.create(grant())).rejects.toThrow("Grant already exists");
    await repos.standingGrants.create(grant({ id: "g2", createdAt: new Date(NOW.getTime() + 1) }));
    await repos.standingGrants.create(grant({ id: "g3", botId: "bot-2" }));
    expect((await repos.standingGrants.listByBot("bot-1")).map((each) => each.id)).toEqual([
      "g2",
      "g1",
    ]);
    expect((await repos.standingGrants.findById("bot-1", "g1"))?.id).toBe("g1");
    await expect(repos.standingGrants.findById("bot-2", "g1")).resolves.toBeNull();
    await repos.standingGrants.update(grant({ botId: "bot-2", revokedAt: NOW }));
    expect((await repos.standingGrants.findById("bot-1", "g1"))?.revokedAt).toBeNull();
    await repos.standingGrants.update(grant({ revokedAt: NOW }));
    expect((await repos.standingGrants.findById("bot-1", "g1"))?.revokedAt).toEqual(NOW);
  });

  it("counts today's items made under the grant as its use, by grantId", async () => {
    const repos = createMemoryRepos();
    const under = { destinationId: "c1:blog", grantId: "g1" };
    await repos.marketingItems.create(item(under));
    await repos.marketingItems.create(item({ ...under, status: "failed" }));
    // A card's item, a Feed approval and another grant's item at the same destination are not its use.
    await repos.marketingItems.create(item({ destinationId: "c1:blog", blockId: "card" }));
    await repos.marketingItems.create(item({ destinationId: "c1:blog", approvedAt: NOW }));
    await repos.marketingItems.create(item({ destinationId: "c1:blog", grantId: "g2" }));
    await repos.marketingItems.create(item({ ...under, botId: "bot-2" }));
    await repos.marketingItems.create(
      item({ ...under, createdAt: new Date(NOW.getTime() - 13 * 3_600_000) }),
    );
    await repos.marketingItems.create(
      item({ ...under, createdAt: new Date(Date.UTC(2026, 9, 11)) }),
    );
    await expect(repos.standingGrants.countUsedToday(grant(), NOW)).resolves.toBe(3);
    await expect(
      repos.standingGrants.countUsedToday(grant(), new Date(NOW.getTime() + DAY)),
    ).resolves.toBe(0);
  });
});
