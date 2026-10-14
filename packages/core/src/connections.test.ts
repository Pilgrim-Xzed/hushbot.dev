import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { BotNotFoundError } from "./chat.js";
import type { ConnectionDeps } from "./connections.js";
import {
  beginConnection,
  CONNECTION_PENDING_TTL_MS,
  checkConnection,
  completeConnection,
  completeTokenConnection,
  connectionStatusAt,
  connectWithToken,
  findConnectedDestination,
  isConnectionPendingLive,
  listConnectionDestinations,
  listConnections,
  revokeAllForBot,
  revokeAllForUser,
  revokeConnection,
  TOKEN_REFRESH_SKEW_MS,
  wireConnection,
  withFreshToken,
  wordPressApplicationSecret,
} from "./connections.js";
import type { Connection, StandingGrant } from "./domain.js";
import {
  ConnectionNotFoundError,
  ConnectionStateError,
  DeliveryError,
  ProviderUnavailableError,
} from "./errors.js";
import { createProviderRegistry } from "./integrations/registry.js";
import type { TestProviders } from "./integrations/test-support.js";
import {
  createTestCmsPublisher,
  createTestOAuthClient,
  createTestProviders,
} from "./integrations/test-support.js";
import { decodeConnectionToken } from "./integrations/token-blob.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";
import { codeChallenge } from "./oauth-state.js";
import type { Repos } from "./repos.js";
import type { MemoryVault } from "./secret-vault.js";
import { createMemoryVault } from "./secret-vault.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const STATE_KEY = "test-state-key-0123456789abcdef";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OWNER = { userId: "u1", botId: "bot-1" };

interface Context extends TestProviders {
  deps: ConnectionDeps;
  clock: { now: Date };
  vault: MemoryVault;
  repos: Repos;
}

async function context(
  options: { oauth?: { refreshable?: boolean; accessMs?: number } } = {},
): Promise<Context> {
  const clock = { now: NOW };
  const now = () => clock.now;
  const vault = createMemoryVault();
  const repos = createMemoryRepos();
  const providers = createTestProviders({ vault, now, oauth: options.oauth });
  const deps: ConnectionDeps = {
    repos,
    now,
    locks: createBotLocks(),
    vault,
    providers: providers.registry,
    stateKey: STATE_KEY,
  };
  await seedBot(repos, "bot-1", "u1");
  return { deps, clock, vault, repos, ...providers };
}

async function seedBot(repos: Repos, id: string, userId: string): Promise<void> {
  await repos.bots.create({
    id,
    userId,
    name: id,
    description: "",
    character: "hush",
    createdAt: NOW,
  });
}

/** What a browser brings back from the authorize URL. */
function callbackParams(authorizeUrl: string): { code: string; state: string } {
  const url = new URL(authorizeUrl);
  return { code: url.searchParams.get("code") ?? "", state: url.searchParams.get("state") ?? "" };
}

async function connectFake(ctx: Context, owner = OWNER): Promise<Connection> {
  const begun = await beginConnection(ctx.deps, { ...owner, provider: "fake" });
  const { code, state } = callbackParams(begun.authorizeUrl);
  const { connection } = await completeConnection(ctx.deps, { provider: "fake", state, code });
  return connection;
}

async function blobOf(ctx: Context, connection: Connection) {
  return decodeConnectionToken(await ctx.vault.get({ id: connection.secretId ?? "" }));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection");
}

function grant(
  botId: string,
  destinationId: string,
  over: Partial<StandingGrant> = {},
): StandingGrant {
  return {
    id: `grant-${destinationId}`,
    botId,
    scope: "cms_drafts",
    destinationId,
    cap: 5,
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
    createdAt: NOW,
    revokedAt: null,
    ...over,
  };
}

describe("beginConnection", () => {
  it("issues a pending row, seals the verifier and opens a URL carrying only the state and challenge", async () => {
    const ctx = await context();
    const { authorizeUrl, state, connection } = await beginConnection(ctx.deps, {
      ...OWNER,
      provider: "fake",
    });
    expect(connection.status).toBe("pending");
    expect(connection.kind).toBe("oauth");
    expect(connection.stateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(ctx.vault.size).toBe(1);
    const verifier = await ctx.vault.get({ id: connection.pkceVerifierSecretId ?? "" });
    const url = new URL(authorizeUrl);
    expect(url.searchParams.get("state")).toBe(state);
    expect(url.searchParams.get("code_challenge")).toBe(codeChallenge(verifier));
    expect(authorizeUrl).not.toContain(verifier);
    expect(isConnectionPendingLive(connection, NOW)).toBe(true);
    const listed = await listConnections(ctx.deps, OWNER);
    expect(listed.connections.map((each) => each.id)).toEqual([connection.id]);
    expect(listed.destinations).toEqual([]);
  });

  it("refuses another owner's bot, an unconfigured provider and a pasted-key provider", async () => {
    const ctx = await context();
    await expect(
      beginConnection(ctx.deps, { userId: "u2", botId: "bot-1", provider: "fake" }),
    ).rejects.toThrow(BotNotFoundError);
    await expect(beginConnection(ctx.deps, { ...OWNER, provider: "google" })).rejects.toThrow(
      ProviderUnavailableError,
    );
    ctx.registry.cms.webflow = ctx.cms;
    ctx.registry.oauth.webflow = ctx.oauth;
    await expect(beginConnection(ctx.deps, { ...OWNER, provider: "webflow" })).rejects.toThrow(
      ProviderUnavailableError,
    );
    expect(ctx.vault.size).toBe(0);
  });
});

describe("completeConnection", () => {
  it("connects through the callback with every adapter's destinations and a sealed token", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    expect(connection.status).toBe("connected");
    expect(connection.lastVerifiedAt).toEqual(NOW);
    expect(connection.scopes).toEqual(["read", "write"]);
    expect(connection.expiresAt).toBeUndefined();
    expect(connection.stateHash).toBeUndefined();
    expect(connection.pkceVerifierSecretId).toBeUndefined();
    expect(connection.version).toBe(3);
    expect(ctx.vault.size).toBe(1);
    await expect(blobOf(ctx, connection)).resolves.toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    expect(ctx.oauth.exchanges).toHaveLength(1);
    expect(ctx.oauth.exchanges[0]?.code).toBe("ok");
    expect(ctx.oauth.exchanges[0]?.verifier).toHaveLength(43);
    expect(connection.destinations).toEqual([
      {
        id: `${connection.id}:account`,
        connectionId: connection.id,
        provider: "fake",
        kind: "social",
        name: "Fake",
      },
      {
        id: `${connection.id}:blog`,
        connectionId: connection.id,
        provider: "fake",
        kind: "cms",
        name: "Fake blog",
        fields: [
          { id: "title", type: "PlainText" },
          { id: "body", type: "RichText" },
        ],
      },
      {
        id: `${connection.id}:1`,
        connectionId: connection.id,
        provider: "fake",
        kind: "repo",
        name: "fake/site",
      },
      {
        id: `${connection.id}:sc-domain:fake.invalid`,
        connectionId: connection.id,
        provider: "fake",
        kind: "analytics",
        name: "fake.invalid",
      },
    ]);
    const listed = await listConnections(ctx.deps, OWNER);
    expect(listed.destinations).toEqual(connection.destinations);
    await expect(ctx.repos.connections.findById("bot-1", connection.id)).resolves.toEqual(
      connection,
    );
  });

  it("uses each state once", async () => {
    const ctx = await context();
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const params = callbackParams(begun.authorizeUrl);
    const first = await completeConnection(ctx.deps, { provider: "fake", ...params });
    await expect(completeConnection(ctx.deps, { provider: "fake", ...params })).rejects.toThrow(
      ConnectionStateError,
    );
    await expect(ctx.repos.connections.findById("bot-1", first.connection.id)).resolves.toEqual(
      first.connection,
    );
    expect(ctx.oauth.exchanges).toHaveLength(1);
  });

  it("refuses a state for another provider, an expired, a tampered, an unknown and an unconfigured one", async () => {
    const ctx = await context();
    ctx.registry.oauth.google = createTestOAuthClient({ now: ctx.deps.now, provider: "google" });
    ctx.registry.analytics.google = ctx.analytics;
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const params = callbackParams(begun.authorizeUrl);
    await expect(completeConnection(ctx.deps, { provider: "google", ...params })).rejects.toThrow(
      ConnectionStateError,
    );
    const tampered = `${params.state.slice(0, -1)}${params.state.endsWith("A") ? "B" : "A"}`;
    await expect(
      completeConnection(ctx.deps, { provider: "fake", code: params.code, state: tampered }),
    ).rejects.toThrow(ConnectionStateError);
    await expect(
      completeConnection(ctx.deps, { provider: "fake", code: params.code, state: "nope" }),
    ).rejects.toThrow(ConnectionStateError);
    await expect(
      completeConnection(ctx.deps, { provider: "x", code: params.code, state: params.state }),
    ).rejects.toThrow(ProviderUnavailableError);
    ctx.clock.now = new Date(NOW.getTime() + CONNECTION_PENDING_TTL_MS + 1);
    await expect(completeConnection(ctx.deps, { provider: "fake", ...params })).rejects.toThrow(
      ConnectionStateError,
    );
    expect(ctx.oauth.exchanges).toHaveLength(0);
    // The dead attempt is gone from the owner's view.
    await expect(listConnections(ctx.deps, OWNER)).resolves.toEqual({
      connections: [],
      destinations: [],
    });
  });

  it("keeps nothing when the exchange fails, and the state is spent", async () => {
    const ctx = await context();
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const params = callbackParams(begun.authorizeUrl);
    ctx.oauth.failNext("auth");
    const error = await rejection(completeConnection(ctx.deps, { provider: "fake", ...params }));
    expect(error).toBeInstanceOf(DeliveryError);
    expect((error as DeliveryError).reason).toBe("auth");
    expect((error as DeliveryError).message).toBe("Delivery failed: auth");
    expect(ctx.vault.size).toBe(0);
    await expect(listConnections(ctx.deps, OWNER)).resolves.toMatchObject({ connections: [] });
    await expect(completeConnection(ctx.deps, { provider: "fake", ...params })).rejects.toThrow(
      ConnectionStateError,
    );
  });

  it("keeps nothing when listing destinations fails after the exchange", async () => {
    const ctx = await context();
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    ctx.cms.failNext("network");
    const error = await rejection(
      completeConnection(ctx.deps, { provider: "fake", ...callbackParams(begun.authorizeUrl) }),
    );
    expect((error as DeliveryError).reason).toBe("network");
    expect(ctx.vault.size).toBe(0);
    const row = await ctx.repos.connections.findById("bot-1", begun.connection.id);
    expect(row?.status).toBe("pending");
    expect(row?.secretId).toBeUndefined();
    await expect(listConnections(ctx.deps, OWNER)).resolves.toMatchObject({ connections: [] });
  });

  it("records a grant end when the provider cannot refresh, and reads expired past it", async () => {
    const ctx = await context({ oauth: { refreshable: false, accessMs: 60 * DAY } });
    const connection = await connectFake(ctx);
    expect(connection.expiresAt).toEqual(new Date(NOW.getTime() + 60 * DAY));
    const blob = await blobOf(ctx, connection);
    expect(blob.refreshToken).toBeUndefined();
    expect(blob.expiresAt).toBe(new Date(NOW.getTime() + 60 * DAY).toISOString());
    expect(connectionStatusAt(connection, NOW)).toBe("connected");
    ctx.clock.now = new Date(NOW.getTime() + 60 * DAY);
    expect(connectionStatusAt(connection, ctx.clock.now)).toBe("expired");
    expect(wireConnection(connection, ctx.clock.now).status).toBe("expired");
    await expect(
      findConnectedDestination(ctx.deps, {
        botId: "bot-1",
        destinationId: `${connection.id}:blog`,
      }),
    ).resolves.toBeNull();
    await expect(listConnections(ctx.deps, OWNER)).resolves.toMatchObject({ destinations: [] });
  });
});

describe("connectWithToken", () => {
  async function tokenContext() {
    const ctx = await context();
    const cms = createTestCmsPublisher({ vault: ctx.vault, now: ctx.deps.now });
    ctx.deps.providers = createProviderRegistry({ cms: { webflow: cms } });
    return { ctx, cms };
  }

  it("verifies a pasted key with one read call, seals it and lists destinations", async () => {
    const { ctx, cms } = await tokenContext();
    const { connection, destinations } = await connectWithToken(ctx.deps, {
      ...OWNER,
      provider: "webflow",
      secret: "pasted-key",
      target: "https://site.example",
    });
    expect(connection.status).toBe("connected");
    expect(connection.kind).toBe("token");
    expect(connection.version).toBe(1);
    expect(cms.calls).toEqual(["pasted-key", "pasted-key"]);
    await expect(blobOf(ctx, connection)).resolves.toEqual({
      accessToken: "pasted-key",
      target: "https://site.example",
    });
    expect(destinations.map((each) => each.id)).toEqual([`${connection.id}:blog`]);
    expect(JSON.stringify(connection)).not.toContain("pasted-key");
    expect(JSON.stringify(wireConnection(connection, NOW))).not.toContain("pasted-key");
    await expect(ctx.repos.connections.findById("bot-1", connection.id)).resolves.toEqual(
      connection,
    );
  });

  it("deletes the key when verification fails and stores no row", async () => {
    const { ctx, cms } = await tokenContext();
    cms.failNext("auth");
    const error = await rejection(
      connectWithToken(ctx.deps, { ...OWNER, provider: "webflow", secret: "pasted-key" }),
    );
    expect((error as DeliveryError).reason).toBe("auth");
    expect(ctx.vault.size).toBe(0);
    await expect(ctx.repos.connections.listByBot("bot-1")).resolves.toEqual([]);
  });

  it("refuses browser-only and unconfigured providers, and another owner's bot", async () => {
    const { ctx } = await tokenContext();
    await expect(
      connectWithToken(ctx.deps, { ...OWNER, provider: "google", secret: "k" }),
    ).rejects.toThrow(ProviderUnavailableError);
    await expect(
      connectWithToken(ctx.deps, { ...OWNER, provider: "ghost", secret: "k" }),
    ).rejects.toThrow(ProviderUnavailableError);
    await expect(
      connectWithToken(ctx.deps, {
        userId: "u2",
        botId: "bot-1",
        provider: "webflow",
        secret: "k",
      }),
    ).rejects.toThrow(BotNotFoundError);
    expect(ctx.vault.size).toBe(0);
  });
});

describe("completeTokenConnection", () => {
  it("connects WordPress from the state a hush:// hand-back names", async () => {
    const ctx = await context();
    ctx.registry.oauth.wordpress = createTestOAuthClient({
      now: ctx.deps.now,
      provider: "wordpress",
    });
    ctx.registry.cms.wordpress = ctx.cms;
    const target = "https://blog.example";
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "wordpress", target });
    expect(new URL(begun.authorizeUrl).searchParams.get("target")).toBe(target);
    const { connection } = await completeTokenConnection(ctx.deps, {
      provider: "wordpress",
      state: begun.state,
      secret: wordPressApplicationSecret({ login: "editor", password: "abcd efgh" }),
      target,
    });
    expect(connection.status).toBe("connected");
    expect(connection.kind).toBe("token");
    expect(ctx.vault.size).toBe(1);
    await expect(blobOf(ctx, connection)).resolves.toEqual({
      accessToken: "editor:abcd efgh",
      target,
    });
    expect(ctx.cms.calls).toEqual(["editor:abcd efgh", "editor:abcd efgh"]);
    await expect(
      completeTokenConnection(ctx.deps, { provider: "wordpress", state: begun.state, secret: "x" }),
    ).rejects.toThrow(ConnectionStateError);
    await expect(
      completeTokenConnection(ctx.deps, { provider: "ghost", state: begun.state, secret: "x" }),
    ).rejects.toThrow(ProviderUnavailableError);
  });

  it("takes the hand-back only from the site named at Connect, by origin", async () => {
    const ctx = await context();
    ctx.registry.oauth.wordpress = createTestOAuthClient({
      now: ctx.deps.now,
      provider: "wordpress",
    });
    ctx.registry.cms.wordpress = ctx.cms;
    const begun = await beginConnection(ctx.deps, {
      ...OWNER,
      provider: "wordpress",
      target: "https://blog.example",
    });
    const secret = wordPressApplicationSecret({ login: "editor", password: "abcd efgh" });
    const handBack = (target?: string) =>
      completeTokenConnection(ctx.deps, {
        provider: "wordpress",
        state: begun.state,
        secret,
        ...(target ? { target } : {}),
      });
    // Whoever saw the state cannot point the bot at their own site, nor at none.
    await expect(handBack("https://other.example")).rejects.toThrow(ConnectionStateError);
    await expect(handBack()).rejects.toThrow(ConnectionStateError);
    expect(ctx.cms.calls).toEqual([]);
    expect(ctx.vault.size).toBe(1);
    // A subdirectory install reports its path; the origin is what was named.
    const { connection } = await handBack("https://blog.example/wp");
    expect(connection.status).toBe("connected");
    await expect(blobOf(ctx, connection)).resolves.toEqual({
      accessToken: "editor:abcd efgh",
      target: "https://blog.example/wp",
    });
  });
});

describe("checkConnection", () => {
  it("returns the label once and moves lastVerifiedAt, storing neither", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.social.calls.length = 0;
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const checked = await checkConnection(ctx.deps, { ...OWNER, id: connection.id });
    expect(checked.label).toBe("@fake-account");
    expect(checked.connection.status).toBe("connected");
    expect(checked.connection.lastVerifiedAt).toEqual(ctx.clock.now);
    expect(ctx.social.calls).toEqual(["access-1"]);
    const stored = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(stored?.lastVerifiedAt).toEqual(ctx.clock.now);
    expect(JSON.stringify(stored)).not.toContain("fake-account");
    expect(JSON.stringify(wireConnection(checked.connection, ctx.clock.now))).not.toContain(
      "fake-account",
    );
  });

  it("marks the connection expired when the provider refuses the token, and revives it later", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.social.failNext("auth");
    const refused = await checkConnection(ctx.deps, { ...OWNER, id: connection.id });
    expect(refused).toMatchObject({ label: null, connection: { status: "expired" } });
    expect((await ctx.repos.connections.findById("bot-1", connection.id))?.status).toBe("expired");
    expect(ctx.vault.size).toBe(1);
    const revived = await checkConnection(ctx.deps, { ...OWNER, id: connection.id });
    expect(revived).toMatchObject({ label: "@fake-account", connection: { status: "connected" } });
  });

  it("passes other failures through as fixed text and leaves the row alone", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.social.failNext("rate_limit");
    const error = await rejection(checkConnection(ctx.deps, { ...OWNER, id: connection.id }));
    expect((error as DeliveryError).reason).toBe("rate_limit");
    expect((error as Error).message).toBe("Delivery failed: rate_limit");
    expect((await ctx.repos.connections.findById("bot-1", connection.id))?.status).toBe(
      "connected",
    );
  });

  it("returns pending and revoked rows untouched, and a null label when the provider has none", async () => {
    const ctx = await context();
    const pending = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    await expect(
      checkConnection(ctx.deps, { ...OWNER, id: pending.connection.id }),
    ).resolves.toEqual({
      connection: pending.connection,
      label: null,
    });
    const connection = await connectFake(ctx);
    ctx.social.labelText = "  ";
    await expect(checkConnection(ctx.deps, { ...OWNER, id: connection.id })).resolves.toMatchObject(
      {
        label: null,
        connection: { status: "connected" },
      },
    );
    const revoked = await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    ctx.social.calls.length = 0;
    await expect(checkConnection(ctx.deps, { ...OWNER, id: connection.id })).resolves.toEqual({
      connection: revoked,
      label: null,
    });
    expect(ctx.social.calls).toEqual([]);
  });

  it("throws for unknown ids and other owners", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    await expect(checkConnection(ctx.deps, { ...OWNER, id: "nope" })).rejects.toThrow(
      ConnectionNotFoundError,
    );
    await expect(
      checkConnection(ctx.deps, { userId: "u2", botId: "bot-1", id: connection.id }),
    ).rejects.toThrow(BotNotFoundError);
  });
});

describe("withFreshToken", () => {
  const publish = (ctx: Context) => (connection: Connection, secret: { id: string }) =>
    ctx.social.publish({ connection: secret, text: "hello", idempotencyKey: connection.id });

  it("runs work with the current token when it is not due", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    // Refreshable: the row carries no grant end of its own.
    expect(connection.expiresAt).toBeUndefined();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const receipt = await withFreshToken(ctx.deps, connection, publish(ctx));
    expect(receipt.remoteId).toMatch(/^\d+$/);
    expect(ctx.social.calls).toEqual(["access-1"]);
    expect(ctx.oauth.refreshes).toEqual([]);
  });

  it("rejects obsolete stored credentials before using even an unexpired access token", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.deps.providers.oauth.fake = {
      ...ctx.oauth,
      validateStoredGrant() {
        throw new DeliveryError("auth");
      },
    };
    await expect(withFreshToken(ctx.deps, connection, publish(ctx))).rejects.toThrow(
      "Delivery failed: auth",
    );
    expect(ctx.social.calls).toEqual([]);
    expect(ctx.oauth.refreshes).toEqual([]);
    expect((await ctx.repos.connections.findById(OWNER.botId, connection.id))?.status).toBe(
      "expired",
    );
  });

  it("refreshes a due token under the lock, swapping the sealed blob atomically", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR - TOKEN_REFRESH_SKEW_MS);
    await withFreshToken(ctx.deps, connection, publish(ctx));
    expect(ctx.oauth.refreshes).toEqual(["refresh-1"]);
    expect(ctx.social.calls).toEqual(["access-2"]);
    const fresh = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(fresh?.secretId).toBeDefined();
    expect(fresh?.secretId).not.toBe(connection.secretId);
    expect(fresh?.version).toBe(connection.version + 1);
    expect(fresh?.status).toBe("connected");
    expect(ctx.vault.size).toBe(1);
    expect(ctx.vault.has({ id: connection.secretId ?? "" })).toBe(false);
    await expect(blobOf(ctx, fresh as Connection)).resolves.toEqual({
      accessToken: "access-2",
      refreshToken: "refresh-2",
      expiresAt: new Date(ctx.clock.now.getTime() + 2 * HOUR).toISOString(),
    });
  });

  it("refreshes once for two concurrent calls", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await Promise.all([
      withFreshToken(ctx.deps, connection, publish(ctx)),
      withFreshToken(ctx.deps, connection, publish(ctx)),
    ]);
    expect(ctx.oauth.refreshes).toEqual(["refresh-1"]);
    expect(ctx.social.calls).toEqual(["access-2", "access-2"]);
    expect(ctx.vault.size).toBe(1);
  });

  it("expires the connection when the refresh is refused", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    ctx.oauth.failNext("auth");
    const error = await rejection(withFreshToken(ctx.deps, connection, publish(ctx)));
    expect((error as DeliveryError).reason).toBe("auth");
    expect((await ctx.repos.connections.findById("bot-1", connection.id))?.status).toBe("expired");
    expect(ctx.social.calls).toEqual([]);
  });

  it("leaves the connection alone when the refresh cannot reach the provider", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    ctx.oauth.failNext("network");
    const error = await rejection(withFreshToken(ctx.deps, connection, publish(ctx)));
    expect((error as DeliveryError).reason).toBe("network");
    const row = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(row?.status).toBe("connected");
    expect(row?.secretId).toBe(connection.secretId);
    expect(ctx.vault.size).toBe(1);
  });

  it("expires a connection whose provider refused the token during work", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.social.failNext("auth");
    const error = await rejection(withFreshToken(ctx.deps, connection, publish(ctx)));
    expect((error as DeliveryError).reason).toBe("auth");
    expect((await ctx.repos.connections.findById("bot-1", connection.id))?.status).toBe("expired");
  });

  it("refuses pending and revoked connections without touching them", async () => {
    const ctx = await context();
    const pending = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    await expect(withFreshToken(ctx.deps, pending.connection, publish(ctx))).rejects.toMatchObject({
      reason: "auth",
    });
    const connection = await connectFake(ctx);
    await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    await expect(withFreshToken(ctx.deps, connection, publish(ctx))).rejects.toMatchObject({
      reason: "auth",
    });
    expect((await ctx.repos.connections.findById("bot-1", connection.id))?.status).toBe("revoked");
    expect(ctx.social.calls).toEqual([]);
  });

  it("expires at the grant end, and a due token without a refresh token", async () => {
    const ended = await context({ oauth: { refreshable: false, accessMs: 60 * DAY } });
    const long = await connectFake(ended);
    ended.clock.now = new Date(NOW.getTime() + 60 * DAY);
    await expect(withFreshToken(ended.deps, long, publish(ended))).rejects.toMatchObject({
      reason: "auth",
    });
    expect((await ended.repos.connections.findById("bot-1", long.id))?.status).toBe("expired");
    expect(ended.oauth.refreshes).toEqual([]);

    const short = await context({ oauth: { refreshable: false, accessMs: 2 * HOUR } });
    const connection = await connectFake(short);
    short.clock.now = new Date(NOW.getTime() + 2 * HOUR - TOKEN_REFRESH_SKEW_MS);
    await expect(withFreshToken(short.deps, connection, publish(short))).rejects.toMatchObject({
      reason: "auth",
    });
    expect((await short.repos.connections.findById("bot-1", connection.id))?.status).toBe(
      "expired",
    );
    expect(short.oauth.refreshes).toEqual([]);
  });
});

describe("listConnectionDestinations", () => {
  it("re-lists from the provider and stores the result", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.cms.listing = [...ctx.cms.listing, { id: "news", name: "Fake news", fields: [] }];
    const { destinations } = await listConnectionDestinations(ctx.deps, {
      ...OWNER,
      id: connection.id,
    });
    expect(destinations.map((each) => each.id)).toContain(`${connection.id}:news`);
    const stored = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(stored?.destinations).toEqual(destinations);
    expect(stored?.version).toBe(connection.version + 1);
  });

  it("refuses a connection that is not connected", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    await expect(
      listConnectionDestinations(ctx.deps, { ...OWNER, id: connection.id }),
    ).rejects.toMatchObject({ reason: "auth" });
  });
});

describe("revokeConnection", () => {
  it("revokes at the provider, deletes the sealed token and ends the bot's grants there", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    await ctx.repos.standingGrants.create(grant("bot-1", `${connection.id}:blog`));
    await ctx.repos.standingGrants.create(grant("bot-1", "other:blog"));
    const revoked = await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedAt).toEqual(NOW);
    expect(revoked.secretId).toBeUndefined();
    expect(ctx.oauth.revoked).toEqual(["access-1"]);
    expect(ctx.vault.size).toBe(0);
    await expect(ctx.repos.connections.findById("bot-1", connection.id)).resolves.toEqual(revoked);
    const grants = await ctx.repos.standingGrants.listByBot("bot-1");
    expect(
      grants.find((each) => each.destinationId === `${connection.id}:blog`)?.revokedAt,
    ).toEqual(NOW);
    expect(grants.find((each) => each.destinationId === "other:blog")?.revokedAt).toBeNull();
    // Idempotent: no second provider call, same row.
    await expect(revokeConnection(ctx.deps, { ...OWNER, id: connection.id })).resolves.toEqual(
      revoked,
    );
    expect(ctx.oauth.revoked).toHaveLength(1);
    const listed = await listConnections(ctx.deps, OWNER);
    expect(listed.connections.map((each) => each.status)).toEqual(["revoked"]);
    expect(listed.destinations).toEqual([]);
  });

  it("ends a mandate there with a targeted write, so a pause made meanwhile survives", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    const mandate = grant("bot-1", `${connection.id}:blog`, {
      scope: "cms_publish",
      cap: 1,
      holdMinutes: 240,
      minGapMinutes: 0,
      consentVersion: 1,
    });
    await ctx.repos.standingGrants.create(mandate);
    // A breaker pauses the mandate between the revoke's read and its write.
    const listByBot = ctx.repos.standingGrants.listByBot.bind(ctx.repos.standingGrants);
    const standingGrants = {
      ...ctx.repos.standingGrants,
      listByBot: async (botId: string) => {
        const listed = await listByBot(botId);
        await ctx.repos.standingGrants.pause(botId, mandate.id, NOW, "refused");
        return listed;
      },
    };
    await revokeConnection(
      { ...ctx.deps, repos: { ...ctx.repos, standingGrants } },
      { ...OWNER, id: connection.id },
    );
    const [stored] = await ctx.repos.standingGrants.listByBot("bot-1");
    expect(stored).toMatchObject({ revokedAt: NOW, pausedAt: NOW, pauseReason: "refused" });
  });

  it("still ends the connection when the provider's revoke fails", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    ctx.oauth.revokeFails = true;
    const revoked = await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    expect(revoked.status).toBe("revoked");
    expect(ctx.vault.size).toBe(0);
  });

  it("revokes a pending row, dropping its verifier", async () => {
    const ctx = await context();
    const pending = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const revoked = await revokeConnection(ctx.deps, { ...OWNER, id: pending.connection.id });
    expect(revoked.status).toBe("revoked");
    expect(revoked.pkceVerifierSecretId).toBeUndefined();
    expect(revoked.stateHash).toBeUndefined();
    expect(ctx.vault.size).toBe(0);
    expect(ctx.oauth.revoked).toEqual([]);
  });

  it("throws for unknown ids and other owners", async () => {
    const ctx = await context();
    await expect(revokeConnection(ctx.deps, { ...OWNER, id: "nope" })).rejects.toThrow(
      ConnectionNotFoundError,
    );
    await expect(
      revokeConnection(ctx.deps, { userId: "u2", botId: "bot-1", id: "nope" }),
    ).rejects.toThrow(BotNotFoundError);
  });
});

describe("revokeAllForBot and revokeAllForUser", () => {
  it("end every live connection of the bot, then of the owner, and nobody else's", async () => {
    const ctx = await context();
    await seedBot(ctx.repos, "bot-2", "u1");
    await seedBot(ctx.repos, "bot-3", "u2");
    const first = await connectFake(ctx);
    await connectFake(ctx, { userId: "u1", botId: "bot-2" });
    const theirs = await connectFake(ctx, { userId: "u2", botId: "bot-3" });
    await ctx.repos.standingGrants.create(grant("bot-2", "x:blog"));
    expect(ctx.vault.size).toBe(3);
    await expect(revokeAllForBot(ctx.deps, "bot-1")).resolves.toBe(1);
    expect((await ctx.repos.connections.findById("bot-1", first.id))?.status).toBe("revoked");
    await expect(revokeAllForUser(ctx.deps, "u1")).resolves.toBe(1);
    expect(ctx.vault.size).toBe(1);
    expect((await ctx.repos.connections.findById("bot-3", theirs.id))?.status).toBe("connected");
    expect(ctx.oauth.revoked).toEqual(["access-1", "access-2"]);
    await expect(revokeAllForUser(ctx.deps, "u1")).resolves.toBe(0);
  });
});

describe("listConnections and wireConnection", () => {
  it("hides dead pending rows, keeps revoked ones and lists destinations of connected ones only", async () => {
    const ctx = await context();
    const stale = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    ctx.clock.now = new Date(NOW.getTime() + CONNECTION_PENDING_TTL_MS);
    const connected = await connectFake(ctx);
    const revoked = await connectFake(ctx);
    await revokeConnection(ctx.deps, { ...OWNER, id: revoked.id });
    const live = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const listed = await listConnections(ctx.deps, OWNER);
    expect([...listed.connections.map((each) => each.id)].sort()).toEqual(
      [live.connection.id, connected.id, revoked.id].sort(),
    );
    expect(listed.connections.map((each) => each.id)).not.toContain(stale.connection.id);
    // The vault holds the connected token and the live verifier; the stale verifier is gone.
    expect(ctx.vault.size).toBe(2);
    expect(ctx.vault.has({ id: stale.connection.pkceVerifierSecretId ?? "" })).toBe(false);
    expect(listed.destinations.map((each) => each.connectionId)).toEqual(
      connected.destinations.map(() => connected.id),
    );
  });

  it("carries no owner, secret, state or label on the wire", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    const wire = wireConnection(connection, NOW);
    expect(Object.keys(wire).sort()).toEqual([
      "botId",
      "createdAt",
      "id",
      "kind",
      "lastVerifiedAt",
      "provider",
      "revokedAt",
      "scopes",
      "status",
    ]);
    const text = JSON.stringify(wire);
    expect(text).not.toContain("u1");
    expect(text).not.toContain(connection.secretId ?? "secret");
    expect(text).not.toContain("access-");
    expect(wire.lastVerifiedAt).toBe(NOW.toISOString());
    expect(wire.revokedAt).toBeNull();
  });
});

describe("findConnectedDestination", () => {
  it("finds a connected destination of the bot and nothing else", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    const found = await findConnectedDestination(ctx.deps, {
      botId: "bot-1",
      destinationId: `${connection.id}:blog`,
    });
    expect(found?.connection.id).toBe(connection.id);
    expect(found?.destination.kind).toBe("cms");
    for (const destinationId of [`${connection.id}:nope`, "garbage", `other:blog`]) {
      await expect(
        findConnectedDestination(ctx.deps, { botId: "bot-1", destinationId }),
      ).resolves.toBeNull();
    }
    await expect(
      findConnectedDestination(ctx.deps, {
        botId: "bot-2",
        destinationId: `${connection.id}:blog`,
      }),
    ).resolves.toBeNull();
    await revokeConnection(ctx.deps, { ...OWNER, id: connection.id });
    await expect(
      findConnectedDestination(ctx.deps, {
        botId: "bot-1",
        destinationId: `${connection.id}:blog`,
      }),
    ).resolves.toBeNull();
  });
});

describe("provider failures are fixed text", () => {
  it("turns an adapter's own error into a delivery failure that carries none of it", async () => {
    const ctx = await context();
    const pasted = "webflow-site-token-0123456789";
    ctx.registry.cms.webflow = ctx.cms;
    ctx.cms.destinations = async () => {
      throw new Error(`HTTP 500 at https://fake.invalid/?key=${pasted}: body text`);
    };
    const error = await rejection(
      connectWithToken(ctx.deps, { ...OWNER, provider: "webflow", secret: pasted }),
    );
    expect(error).toBeInstanceOf(DeliveryError);
    expect((error as DeliveryError).reason).toBe("provider");
    expect((error as DeliveryError).message).toBe("Delivery failed: provider");
    const dump = inspect(error, { depth: 5 });
    expect(dump).not.toContain(pasted);
    expect(dump).not.toContain("HTTP 500");
    expect(dump).not.toContain("fake.invalid");
    expect(ctx.vault.size).toBe(0);
    await expect(ctx.repos.connections.listByBot("bot-1")).resolves.toEqual([]);
  });

  it("reads a refresh that never reached the provider as network and leaves the row alone", async () => {
    const ctx = await context({ oauth: { accessMs: 2 * HOUR } });
    const connection = await connectFake(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    ctx.oauth.refresh = async (refreshToken) => {
      throw new TypeError(`fetch failed: https://fake.invalid/token?refresh=${refreshToken}`);
    };
    const error = await rejection(
      withFreshToken(ctx.deps, connection, async (_row, secret) => ctx.social.label(secret)),
    );
    expect(error).toBeInstanceOf(DeliveryError);
    expect((error as DeliveryError).reason).toBe("network");
    expect(inspect(error, { depth: 5 })).not.toContain("refresh-");
    const row = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(row?.status).toBe("connected");
    expect(row?.secretId).toBe(connection.secretId);
    expect(ctx.vault.size).toBe(1);
  });

  it("lets core's own errors through a provider call unchanged", async () => {
    const ctx = await context();
    const connection = await connectFake(ctx);
    // The server lost its adapters for the provider (reconfigured): still "not available", not a delivery failure.
    const deps = { ...ctx.deps, providers: createProviderRegistry({ oauth: { fake: ctx.oauth } }) };
    await expect(checkConnection(deps, { ...OWNER, id: connection.id })).rejects.toThrow(
      ProviderUnavailableError,
    );
    const row = await ctx.repos.connections.findById("bot-1", connection.id);
    expect(row?.status).toBe("connected");
  });
});

describe("pending flows", () => {
  it("retires the bot's earlier pending flows for the provider, and no other's", async () => {
    const ctx = await context();
    ctx.registry.oauth.x = createTestOAuthClient({ now: ctx.deps.now, provider: "x" });
    ctx.registry.social.x = ctx.social;
    const other = await beginConnection(ctx.deps, { ...OWNER, provider: "x" });
    const first = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    const second = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    expect(ctx.vault.has({ id: first.connection.pkceVerifierSecretId ?? "" })).toBe(false);
    expect(ctx.vault.has({ id: second.connection.pkceVerifierSecretId ?? "" })).toBe(true);
    expect(ctx.vault.has({ id: other.connection.pkceVerifierSecretId ?? "" })).toBe(true);
    const retired = await ctx.repos.connections.findById("bot-1", first.connection.id);
    expect(retired?.status).toBe("pending");
    expect(retired?.stateHash).toBeUndefined();
    expect(retired?.pkceVerifierSecretId).toBeUndefined();
    await expect(
      completeConnection(ctx.deps, { provider: "fake", ...callbackParams(first.authorizeUrl) }),
    ).rejects.toThrow(ConnectionStateError);
    const listed = await listConnections(ctx.deps, OWNER);
    expect([...listed.connections.map((each) => each.id)].sort()).toEqual(
      [second.connection.id, other.connection.id].sort(),
    );
    const { connection } = await completeConnection(ctx.deps, {
      provider: "fake",
      ...callbackParams(second.authorizeUrl),
    });
    expect(connection.status).toBe("connected");
    expect(isConnectionPendingLive(other.connection, NOW)).toBe(true);
  });

  it("keeps nothing in the vault when the row cannot be stored", async () => {
    const ctx = await context();
    const repos: Repos = {
      ...ctx.repos,
      connections: {
        ...ctx.repos.connections,
        async create() {
          throw new Error("Connection already exists");
        },
      },
    };
    const deps = { ...ctx.deps, repos };
    await expect(beginConnection(deps, { ...OWNER, provider: "fake" })).rejects.toThrow(
      "Connection already exists",
    );
    expect(ctx.vault.size).toBe(0);
    ctx.registry.cms.webflow = ctx.cms;
    await expect(
      connectWithToken(deps, { ...OWNER, provider: "webflow", secret: "pasted-key" }),
    ).rejects.toThrow("Connection already exists");
    expect(ctx.vault.size).toBe(0);
  });

  it("refuses a grant the blob cannot hold, keeping nothing", async () => {
    const ctx = await context();
    const begun = await beginConnection(ctx.deps, { ...OWNER, provider: "fake" });
    ctx.oauth.exchange = async () => ({ accessToken: "", scopes: [] });
    const params = callbackParams(begun.authorizeUrl);
    const error = await rejection(completeConnection(ctx.deps, { provider: "fake", ...params }));
    expect(error).toBeInstanceOf(DeliveryError);
    expect((error as DeliveryError).reason).toBe("provider");
    expect(ctx.vault.size).toBe(0);
    await expect(completeConnection(ctx.deps, { provider: "fake", ...params })).rejects.toThrow(
      ConnectionStateError,
    );
    await expect(listConnections(ctx.deps, OWNER)).resolves.toMatchObject({ connections: [] });
  });
});
