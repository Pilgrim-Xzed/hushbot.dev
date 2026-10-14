import { randomBytes, randomUUID } from "node:crypto";
import type { FakeCmsPublisher, FakeSocialPublisher } from "@hush/adapters";
import {
  createFakeCmsPublisher,
  createFakeOAuthClient,
  createFakeRepoProvider,
  createFakeSocialPublisher,
  createInProcessQueue,
  createWordPressOAuthClient,
  FAKE_BLOG_DESTINATION,
  WORDPRESS_APP_ID,
} from "@hush/adapters";
import type {
  AutopilotView,
  appContract,
  MarketingBlock,
  MarketingItem as WireMarketingItem,
} from "@hush/contracts";
import {
  autopilotErrors,
  CMO_DIGEST_HEADING,
  CONNECTIONS_CALLBACK_PATH,
  CONNECTIONS_WORDPRESS_PATH,
  CONSENT_VERSION,
  localDateKey,
  localMinuteOfDay,
  splitXThread,
  takeDownErrors,
  X_POST_MILLICENTS,
} from "@hush/contracts";
import type {
  AgentRuntime,
  ConnectionDeps,
  Critic,
  JobDeps,
  JobName,
  JobPayload,
  MarketingItem,
  OAuthClient,
  SecretRef,
  SocialPublisher,
} from "@hush/core";
import {
  cmoPageId,
  createBotLocks,
  createMemoryRepos,
  createMemoryVault,
  createProviderRegistry,
  DeliveryError,
  JOB_HANDLERS,
  MARKETING_DELIVERY_RESCAN_MS,
  marketingBodyHash,
  PartialPublishError,
} from "@hush/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

type AppClient = ContractRouterClient<typeof appContract>;

const API = "http://127.0.0.1:3102";
const CALLBACK = `${API}${CONNECTIONS_CALLBACK_PATH}/fake`;
const WEB_ORIGIN = "http://127.0.0.1:5175";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The ledger's jobs over the real handlers, run only on `drain()`, so a test sees each state in turn. */
function createTestQueue(deps: JobDeps) {
  const pending: { name: JobName; payload: JobPayload }[] = [];
  return {
    async enqueue(name: JobName, payload: JobPayload) {
      pending.push({ name, payload });
    },
    get size() {
      return pending.length;
    },
    async drain() {
      for (let job = pending.shift(); job; job = pending.shift()) {
        await JOB_HANDLERS[job.name](deps, job.payload);
      }
    },
  };
}

/** A runtime that answers at once, so an authorization's run settles. */
const runtime: AgentRuntime = {
  inference: "standard",
  async *run() {
    yield { type: "done", text: "Sample reply." };
  },
};

/**
 * The app with the development provider wired the way the composition root
 * does it, plus the fake CMS under the token providers (so a pasted key and
 * the WordPress route have an adapter to verify with), the real WordPress
 * authorize client (the desktop flow's begin) and, under "github", an
 * install client that records what the callback hands it over the fake code
 * host, all over a memory vault and the in-process queue. Nothing here
 * touches the network. `runtime` replaces the model that answers at once;
 * `scheduleTickMs` starts the app's own scheduler, which fires due slots;
 * `critic` reviews proposed copy (none by default). The fake network's
 * deletes are recorded in `deleted`, and a post in `gone` reads as removed
 * on X's own API.
 */
function harness(
  options: { hub?: boolean; runtime?: AgentRuntime; scheduleTickMs?: number; critic?: Critic } = {},
) {
  const repos = createMemoryRepos();
  const clock = { ms: Date.parse("2026-03-02T10:00:00.000Z") };
  const now = () => new Date(clock.ms);
  const locks = createBotLocks();
  const vault = createMemoryVault();
  const social: FakeSocialPublisher = createFakeSocialPublisher({ vault, now });
  // Armed by `breakThread()`: the next thread's head goes out and a later post
  // does not, reported the way the X adapter reports it.
  let threadBreaks = false;
  const gone = new Set<string>();
  const deleted: string[] = [];
  /** A call as the fake makes one: the vault read, then a failure `failNext` armed. */
  const reach = async (connection: SecretRef) => {
    await social.label(connection);
  };
  const network: SocialPublisher = {
    ...social,
    async publish(input) {
      if (!threadBreaks || !input.parts?.length) return social.publish(input);
      threadBreaks = false;
      const head = await social.publish({ ...input, parts: [] });
      throw new PartialPublishError(head.remoteId, head.at);
    },
    async remove({ connection, remoteId }) {
      await reach(connection);
      deleted.push(remoteId);
      gone.add(remoteId);
    },
    async verify(input) {
      if (!gone.has(input.remoteId)) return social.verify(input);
      await reach(input.connection);
      return "removed";
    },
    async metrics(input) {
      if (gone.has(input.remoteId)) {
        await reach(input.connection);
        return null;
      }
      return social.metrics ? social.metrics(input) : null;
    },
  };
  const cms: FakeCmsPublisher = createFakeCmsPublisher({ vault, now });
  const installs: { code: string; installationId: string | undefined }[] = [];
  const github: OAuthClient = {
    provider: "github",
    authorizeUrl: (state) =>
      `https://github.example.test/apps/hush/installations/new?state=${state}`,
    async exchange(code, _verifier, context) {
      installs.push({ code, installationId: context?.installationId });
      return { accessToken: `installation-${context?.installationId}`, scopes: ["contents:write"] };
    },
    async refresh() {
      throw new DeliveryError("auth");
    },
  };
  const providers = createProviderRegistry({
    oauth: {
      fake: createFakeOAuthClient({ callbackUrl: CALLBACK, clock: () => clock.ms }),
      wordpress: createWordPressOAuthClient(),
      github,
    },
    social: { fake: network },
    cms: { fake: cms, ghost: cms, wordpress: cms },
    repo: { github: createFakeRepoProvider({ vault, now }) },
  });
  const stateKey = randomBytes(32);
  const hub: ConnectionDeps | null =
    options.hub === false ? null : { repos, now, locks, vault, providers, stateKey };
  const jobDeps: JobDeps = {
    repos,
    now,
    fetch: { fetchText: async () => ({ status: 404, finalUrl: "", text: "", contentType: "" }) },
    connections: hub,
  };
  const queue = createTestQueue(jobDeps);
  const app = createApp({
    repos,
    now,
    scheduleTickMs: options.scheduleTickMs ?? 0,
    runtime: options.runtime ?? runtime,
    model: "scripted",
    jobs: queue,
    locks,
    ...(hub ? { connections: { vault, providers, stateKey } } : {}),
    ...(options.critic ? { critic: options.critic } : {}),
  });
  const settle = async (botId: string) => {
    for (let attempt = 0; attempt < 2000; attempt += 1) {
      const run = await repos.runs.findLatestByBot(botId);
      if (run && run.status !== "queued" && run.status !== "running") return run;
      await sleep(1);
    }
    throw new Error("Sample run did not settle");
  };
  return {
    repos,
    clock,
    app,
    vault,
    social,
    cms,
    installs,
    queue,
    jobDeps,
    client: connect(app),
    another: () => connect(app),
    settle,
    breakThread: () => {
      threadBreaks = true;
    },
    gone,
    deleted,
  };
}

/** A client with its own cookie jar, so one app can serve several accounts. */
function connect(app: Hono): AppClient {
  let cookie: string | undefined;
  return createORPCClient(
    new RPCLink({
      url: "http://hush.test/rpc",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        const response = await app.request(request);
        const changed = response.headers.getSetCookie().at(-1);
        if (changed) cookie = changed.split(";", 1)[0];
        return response;
      },
    }),
  );
}

/** A new account on the largest plan with a CMO bot, so every gated action passes. */
async function signIn(client: AppClient): Promise<{ botId: string; spaceId: string | undefined }> {
  await client.auth.onboard();
  await client.auth.confirmBackup();
  await client.teams.create({ name: "Fictional workspace" });
  await client.billing.subscribe({ planId: "top_secret", term: "month" });
  const { bot } = await client.bots.create({ name: "CMO", templateId: "cmo", clientNonce: "cmo" });
  return { botId: bot.id, spaceId: bot.templateSpaceId };
}

/** The browser's leg of the fake flow: a plain GET of the authorize URL, which is the callback itself. */
async function openAuthorizeUrl(app: Hono, authorizeUrl: string): Promise<Response> {
  const url = new URL(authorizeUrl);
  expect(url.origin).toBe(API);
  return app.request(`${url.pathname}${url.search}`);
}

/** Begin and complete a fake connection; returns the connection and its destinations. */
async function connectFake(f: ReturnType<typeof harness>, botId: string) {
  const { authorizeUrl } = await f.client.connections.begin({ botId, provider: "fake" });
  const page = await openAuthorizeUrl(f.app, authorizeUrl);
  expect(page.status).toBe(200);
  const { connections, destinations } = await f.client.connections.list({ botId });
  const connection = connections.find((entry) => entry.status === "connected");
  if (!connection) throw new Error("Fake connection did not connect");
  return { connection, destinations, authorizeUrl };
}

/** A publish card from the bot, as its run would have presented it, ready for the owner's answer. */
async function presentPublishCard(
  f: ReturnType<typeof harness>,
  botId: string,
  items: MarketingBlock["card"] extends infer C
    ? C extends { type: "publish"; items: infer I }
      ? I
      : never
    : never,
): Promise<MarketingBlock> {
  const block: MarketingBlock = {
    kind: "marketing",
    id: `publish-${randomUUID().slice(0, 8)}`,
    version: 1,
    card: { type: "publish", objective: "A fictional Morrow launch", items },
  };
  await f.repos.messages.append(botId, (seq) => ({
    id: `proposal-${block.id}`,
    botId,
    seq,
    role: "bot",
    blocks: [structuredClone(block)],
    createdAt: new Date(f.clock.ms),
  }));
  return block;
}

const post = (id: string, channel: "x" | "cms", destinationId?: string) => ({
  id,
  kind: channel === "cms" ? ("article" as const) : ("post" as const),
  channel,
  title: `Fictional ${id}`,
  body: `A fictional ${channel} piece about imaginary lighthouses (${id}).`,
  path: destinationId ? ("api" as const) : ("handoff" as const),
  ...(destinationId ? { destinationId } : {}),
});

describe("system.status connections", () => {
  it("lists the providers the server can connect, and none without a hub", async () => {
    const f = harness();
    await signIn(f.client);
    expect((await f.client.system.status()).connections.providers).toEqual([
      "github",
      "wordpress",
      "ghost",
      "fake",
    ]);
    const bare = harness({ hub: false });
    await signIn(bare.client);
    expect((await bare.client.system.status()).connections.providers).toEqual([]);
  });
});

describe("the fake provider end to end", () => {
  it("begins, completes on the callback, lists destinations, publishes an authorized item with a receipt", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { authorizeUrl } = await f.client.connections.begin({ botId, provider: "fake" });
    // The authorize URL is the API's own callback with a signed state; the state never shows elsewhere.
    expect(authorizeUrl.startsWith(`${CALLBACK}?code=fake-ok&state=1.`)).toBe(true);
    const pending = await f.client.connections.list({ botId });
    expect(pending.connections).toMatchObject([{ provider: "fake", status: "pending" }]);
    expect(pending.destinations).toEqual([]);

    const page = await openAuthorizeUrl(f.app, authorizeUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await page.text();
    expect(html).toContain("Connected. Return to Hush.");
    expect(html).not.toContain("state=");

    const { connections, destinations } = await f.client.connections.list({ botId });
    expect(connections).toHaveLength(1);
    const connection = connections[0];
    expect(connection).toMatchObject({
      provider: "fake",
      kind: "oauth",
      status: "connected",
      scopes: ["fake"],
      revokedAt: null,
    });
    expect(connection?.lastVerifiedAt).toBe(new Date(f.clock.ms).toISOString());
    // The wire row carries neither a user id nor anything of the vault.
    expect(Object.keys(connection ?? {}).sort()).toEqual([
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
    expect(destinations.map((entry) => [entry.kind, entry.name])).toEqual([
      ["social", "Fake"],
      ["cms", FAKE_BLOG_DESTINATION.name],
    ]);
    const social = destinations.find((entry) => entry.kind === "social");
    expect(social?.id).toBe(`${connection?.id}:account`);
    // One sealed blob for the connection; the PKCE verifier is gone.
    expect(f.vault.size).toBe(1);

    // The owner authorizes an X post at the fake network from a publish card.
    const block = await presentPublishCard(f, botId, [
      post("launch", "x", social?.id),
      post("thread", "x"),
    ]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-launch",
      marketingAnswer: {
        blockId: block.id,
        version: 1,
        action: "authorize",
        selectedIds: ["launch", "thread"],
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    const before = (await f.client.items.list({ botId })).items;
    // Both rows share a createdAt, so their order is by id: compare as a set.
    expect(before.map((item) => `${item.status}/${item.path}`).sort()).toEqual([
      "authorized/api",
      "waiting/handoff",
    ]);
    const queued = before.find((item) => item.path === "api");
    expect(queued?.destinationId).toBe(social?.id);

    // The queue delivers it through the adapter: published, with the provider's receipt.
    expect(f.queue.size).toBe(1);
    await f.queue.drain();
    const after = (await f.client.items.list({ botId })).items;
    const published = after.find((item) => item.id === queued?.id);
    expect(published).toMatchObject({ status: "published", path: "api", version: 3 });
    expect(published?.remoteId).toMatch(/^\d+$/);
    expect(published?.publishedAt).toBe(new Date(f.clock.ms).toISOString());
    expect(published).not.toHaveProperty("failure");
    expect(f.social.inspect().posts.map((entry) => entry.remoteId)).toEqual([published?.remoteId]);
    const feed = await f.client.feed.get({ botId });
    expect(feed.shipped.map((item) => item.id)).toEqual([published?.id]);
  });

  it("refuses a replayed or stale callback with a fixed page, and never names what went wrong", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { authorizeUrl } = await connectFake(f, botId);
    // The state was consumed: a second visit finds nothing.
    const replay = await openAuthorizeUrl(f.app, authorizeUrl);
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("Could not connect. Return to Hush and try again.");
    expect((await f.client.connections.list({ botId })).connections).toHaveLength(1);

    // A pending flow older than ten minutes is dead.
    const stale = await f.client.connections.begin({ botId, provider: "fake" });
    f.clock.ms += 11 * 60_000;
    expect((await openAuthorizeUrl(f.app, stale.authorizeUrl)).status).toBe(400);
    // And the dead pending row no longer lists.
    expect(
      (await f.client.connections.list({ botId })).connections.map((entry) => entry.status),
    ).toEqual(["connected"]);

    // Malformed callbacks: an unknown provider, no state, no code, a wrong code.
    for (const path of [
      `${CONNECTIONS_CALLBACK_PATH}/nope?code=fake-ok&state=1.1.a.b`,
      `${CONNECTIONS_CALLBACK_PATH}/fake?code=fake-ok`,
      `${CONNECTIONS_CALLBACK_PATH}/fake?state=1.1.a.b`,
    ]) {
      const response = await f.app.request(path);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("nope");
    }
    const fresh = await f.client.connections.begin({ botId, provider: "fake" });
    const wrong = new URL(fresh.authorizeUrl);
    wrong.searchParams.set("code", "fake-wrong");
    expect((await f.app.request(`${wrong.pathname}${wrong.search}`)).status).toBe(400);
  });

  it("checks with one live read, returning a label that is never stored", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection } = await connectFake(f, botId);
    f.clock.ms += 5 * 60_000;
    const checked = await f.client.connections.check({ botId, id: connection.id });
    expect(checked.label).toEqual(expect.any(String));
    expect(checked.connection.status).toBe("connected");
    expect(checked.connection.lastVerifiedAt).toBe(new Date(f.clock.ms).toISOString());
    // The stored row holds no label under any name.
    const stored = await f.repos.connections.findById(botId, connection.id);
    expect(JSON.stringify(stored)).not.toContain(checked.label);
    // A token the provider no longer honours reads as expired after a check.
    const secretId = stored?.secretId;
    if (!secretId) throw new Error("No secret");
    await f.vault.delete({ id: secretId });
    const expired = await f.client.connections.check({ botId, id: connection.id });
    expect(expired).toEqual({
      connection: expect.objectContaining({ status: "expired" }),
      label: null,
    });
    expect((await f.client.connections.list({ botId })).destinations).toEqual([]);
  });

  it("reads a grant that ran out as expired, and refreshes one that can refresh", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection } = await connectFake(f, botId);
    // The fake grant's access token lasts an hour and refreshes: still connected after two.
    f.clock.ms += 2 * 60 * 60_000;
    const refreshed = await f.client.connections.check({ botId, id: connection.id });
    expect(refreshed.connection.status).toBe("connected");
    expect(refreshed.label).not.toBeNull();
    // A provider grant with a hard end (LinkedIn's 60 days) reads as expired once past.
    const stored = await f.repos.connections.findById(botId, connection.id);
    if (!stored) throw new Error("No connection");
    await f.repos.connections.update({ ...stored, expiresAt: new Date(f.clock.ms - 1) });
    const listed = await f.client.connections.list({ botId });
    expect(listed.connections[0]?.status).toBe("expired");
    expect(listed.destinations).toEqual([]);
    expect((await f.client.connections.check({ botId, id: connection.id })).connection.status).toBe(
      "expired",
    );
  });

  it("revokes: the secret is deleted, the row reads revoked, and a second revoke is a no-op", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection } = await connectFake(f, botId);
    expect(f.vault.size).toBe(1);
    const revoked = await f.client.connections.revoke({ botId, id: connection.id });
    expect(revoked.connection).toMatchObject({
      status: "revoked",
      revokedAt: new Date(f.clock.ms).toISOString(),
    });
    expect(f.vault.size).toBe(0);
    const again = await f.client.connections.revoke({ botId, id: connection.id });
    expect(again.connection.revokedAt).toBe(revoked.connection.revokedAt);
    const listed = await f.client.connections.list({ botId });
    expect(listed.connections.map((entry) => entry.status)).toEqual(["revoked"]);
    expect(listed.destinations).toEqual([]);
    await expect(
      f.client.connections.destinations({ botId, id: connection.id }),
    ).rejects.toMatchObject({ code: "CONNECTION_FAILED", data: { reason: "auth" } });
  });

  it("scopes every call to the owner and the bot", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection } = await connectFake(f, botId);
    const stranger = f.another();
    const other = await signIn(stranger);
    await expect(stranger.connections.list({ botId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      stranger.connections.check({ botId: other.botId, id: connection.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      stranger.connections.revoke({ botId: other.botId, id: connection.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(f.client.connections.check({ botId, id: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await f.client.connections.list({ botId })).connections).toHaveLength(1);
  });
});

describe("pasted keys", () => {
  it("verifies a pasted key with one read call and stores it connected", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const connected = await f.client.connections.connectToken({
      botId,
      provider: "ghost",
      secret: "fixture-ghost-admin-key",
      target: "https://blog.example.test",
    });
    expect(connected.connection).toMatchObject({
      provider: "ghost",
      kind: "token",
      status: "connected",
    });
    expect(connected.destinations.map((entry) => entry.kind)).toEqual(["cms"]);
    expect(f.vault.size).toBe(1);
    // Never echoed: not in the response, not on the row.
    expect(JSON.stringify(connected)).not.toContain("fixture-ghost-admin-key");
    expect(
      JSON.stringify(await f.repos.connections.findById(botId, connected.connection.id)),
    ).not.toContain("fixture-ghost-admin-key");
  });

  it("refuses a key the provider will not read, with a fixed reason", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    f.cms.failNext("auth");
    await expect(
      f.client.connections.connectToken({
        botId,
        provider: "ghost",
        secret: "fixture-bad-key",
        target: "https://blog.example.test",
      }),
    ).rejects.toMatchObject({ code: "CONNECTION_FAILED", data: { reason: "auth" } });
    expect((await f.client.connections.list({ botId })).connections).toEqual([]);
    expect(f.vault.size).toBe(0);
  });

  it("answers PROVIDER_UNAVAILABLE for a provider this server lacks, and for every write without a hub", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    await expect(
      f.client.connections.connectToken({ botId, provider: "webflow", secret: "fixture-token" }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    await expect(f.client.connections.begin({ botId, provider: "google" })).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
    const bare = harness({ hub: false });
    const owner = await signIn(bare.client);
    expect(await bare.client.connections.list({ botId: owner.botId })).toEqual({
      connections: [],
      destinations: [],
    });
    await expect(
      bare.client.connections.begin({ botId: owner.botId, provider: "fake" }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(
      (await bare.app.request(`${CONNECTIONS_CALLBACK_PATH}/fake?code=x&state=y`)).status,
    ).toBe(400);
  });
});

describe("the GitHub install callback", () => {
  it("requires a user OAuth code and passes the separate installation id for verification", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { authorizeUrl } = await f.client.connections.begin({ botId, provider: "github" });
    const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
    // Neither installation id nor Hush state is proof of GitHub user access.
    const response = await f.app.request(
      `${CONNECTIONS_CALLBACK_PATH}/github?code=user-code&installation_id=4242&setup_action=install&state=${state}`,
    );
    expect(response.status).toBe(200);
    expect(f.installs).toEqual([{ code: "user-code", installationId: "4242" }]);
    const { connections, destinations } = await f.client.connections.list({ botId });
    expect(connections).toMatchObject([
      { provider: "github", kind: "app_install", status: "connected" },
    ]);
    expect(destinations.map((entry) => entry.kind)).toEqual(["repo"]);
    // Without an installation id there is nothing to exchange.
    const again = await f.client.connections.begin({ botId, provider: "github" });
    const bare = new URL(again.authorizeUrl).searchParams.get("state") ?? "";
    expect(
      (await f.app.request(`${CONNECTIONS_CALLBACK_PATH}/github?code=user-code&state=${bare}`))
        .status,
    ).toBe(400);
    expect(
      (
        await f.app.request(
          `${CONNECTIONS_CALLBACK_PATH}/github?installation_id=4242&state=${bare}`,
        )
      ).status,
    ).toBe(400);
    expect(f.installs).toEqual([{ code: "user-code", installationId: "4242" }]);
  });
});

describe("POST /connections/wordpress", () => {
  /** Begin the desktop flow; returns the state the site's page will hand back over hush://. */
  async function beginWordPress(f: ReturnType<typeof harness>, botId: string) {
    const { authorizeUrl } = await f.client.connections.begin({
      botId,
      provider: "wordpress",
      target: "https://blog.example.test",
    });
    // The site's own page, told to send the password to the desktop with the state.
    const url = new URL(authorizeUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://blog.example.test/wp-admin/authorize-application.php",
    );
    // Named per state, so a reconnect never collides with a password the site still holds.
    expect(url.searchParams.get("app_name")).toMatch(/^Hush [0-9a-f]{6}$/);
    expect(url.searchParams.get("app_id")).toBe(WORDPRESS_APP_ID);
    const success = url.searchParams.get("success_url") ?? "";
    expect(success.startsWith("hush://connections/wordpress?state=1.")).toBe(true);
    return new URL(success).searchParams.get("state") ?? "";
  }

  it("refuses a site the adapter could never call, before anything is stored", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    await expect(
      f.client.connections.begin({ botId, provider: "wordpress", target: "https://10.0.0.5" }),
    ).rejects.toMatchObject({ code: "CONNECTION_FAILED", data: { reason: "provider" } });
    expect((await f.client.connections.list({ botId })).connections).toEqual([]);
    expect(f.vault.size).toBe(0);
  });
  const send = async (
    app: Hono,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> =>
    app.request(CONNECTIONS_WORDPRESS_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", origin: WEB_ORIGIN, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("takes the application password in a JSON body and connects the pending row", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const state = await beginWordPress(f, botId);
    expect(state.startsWith("1.")).toBe(true);
    const response = await send(f.app, {
      state,
      siteUrl: "https://blog.example.test",
      login: "editor",
      password: "abcd efgh ijkl mnop",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { connections, destinations } = await f.client.connections.list({ botId });
    expect(connections).toMatchObject([{ provider: "wordpress", status: "connected" }]);
    expect(destinations.map((entry) => entry.kind)).toEqual(["cms"]);
    // The password is sealed, never on the row.
    expect(JSON.stringify(await f.repos.connections.listByBot(botId))).not.toContain("abcd efgh");
    // The state was single-use.
    const replay = await send(f.app, {
      state,
      siteUrl: "https://blog.example.test",
      login: "editor",
      password: "abcd efgh ijkl mnop",
    });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "state" });
  });

  it("refuses a bad body, a foreign state, a cross-site caller and a form post, without echoing", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const state = await beginWordPress(f, botId);
    const good = { state, siteUrl: "https://blog.example.test", login: "editor", password: "pw" };
    expect((await send(f.app, "{not json")).status).toBe(400);
    expect((await send(f.app, { ...good, siteUrl: "http://blog.example.test" })).status).toBe(400);
    expect((await send(f.app, { ...good, state: `${state}x` })).status).toBe(400);
    expect((await send(f.app, good, { origin: "https://evil.example.test" })).status).toBe(403);
    expect(
      (await send(f.app, good, { "content-type": "application/x-www-form-urlencoded" })).status,
    ).toBe(415);
    expect((await send(f.app, good, { "content-length": "100000" })).status).toBe(413);
    // A site the adapter cannot read: a 4xx the desktop reads as rejected, with a fixed reason.
    f.cms.failNext("network");
    const refused = await send(f.app, good);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: "failed", reason: "network" });
    // The pending row was consumed by the refused attempt: begin again to connect.
    expect((await f.client.connections.list({ botId })).connections).toEqual([]);
    const bare = harness({ hub: false });
    expect((await send(bare.app, good)).status).toBe(412);
  });
});

describe("delivery failures and items.retry", () => {
  it("records a failed delivery with a fixed reason, retries it, and refuses stale or wrong retries", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const social = destinations.find((entry) => entry.kind === "social");
    const block = await presentPublishCard(f, botId, [post("launch", "x", social?.id)]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-launch",
      marketingAnswer: {
        blockId: block.id,
        version: 1,
        action: "authorize",
        selectedIds: ["launch"],
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    f.social.failNext("rate_limit");
    await f.queue.drain();
    const failed = (await f.client.items.list({ botId })).items[0];
    expect(failed).toMatchObject({ status: "failed", failure: "rate_limit", path: "api" });
    if (!failed) throw new Error("No item");

    await expect(
      f.client.items.retry({ botId, id: failed.id, version: failed.version - 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const retried = await f.client.items.retry({ botId, id: failed.id, version: failed.version });
    expect(retried.item).toMatchObject({ status: "authorized", version: failed.version + 1 });
    expect(retried.item).not.toHaveProperty("failure");
    // Delivery was queued again and goes through this time.
    expect(f.queue.size).toBe(1);
    await f.queue.drain();
    const published = (await f.client.items.list({ botId })).items[0];
    expect(published).toMatchObject({ status: "published" });
    // Only a failed api item retries.
    await expect(
      f.client.items.retry({ botId, id: published?.id ?? "", version: published?.version ?? 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const stranger = f.another();
    await signIn(stranger);
    await expect(
      stranger.items.retry({ botId, id: failed.id, version: failed.version }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("hands an item off instead of queueing it when its destination is not connected", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection, destinations } = await connectFake(f, botId);
    const social = destinations.find((entry) => entry.kind === "social");
    await f.client.connections.revoke({ botId, id: connection.id });
    const block = await presentPublishCard(f, botId, [post("launch", "x", social?.id)]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-launch",
      marketingAnswer: {
        blockId: block.id,
        version: 1,
        action: "authorize",
        selectedIds: ["launch"],
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    const item = (await f.client.items.list({ botId })).items[0];
    expect(item).toMatchObject({ status: "waiting", path: "handoff" });
    expect(item).not.toHaveProperty("destinationId");
    expect(f.queue.size).toBe(0);
  });
});

describe("standing grants", () => {
  it("creates a grant with an authorization at a cms destination, lists it with its use, and revokes it", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const blog = destinations.find((entry) => entry.kind === "cms");
    if (!blog) throw new Error("No blog");
    const block = await presentPublishCard(f, botId, [post("article", "cms", blog.id)]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-article",
      marketingAnswer: {
        blockId: block.id,
        version: 1,
        action: "authorize",
        selectedIds: ["article"],
        standingGrant: { scope: "cms_drafts", destinationId: blog.id, days: 30, cap: 5 },
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    const { grants } = await f.client.grants.list({ botId });
    expect(grants).toHaveLength(1);
    const grant = grants[0];
    expect(grant).toMatchObject({
      botId,
      scope: "cms_drafts",
      destinationId: blog.id,
      cap: 5,
      usedToday: 0,
      revokedAt: null,
      createdAt: new Date(f.clock.ms).toISOString(),
      expiresAt: new Date(f.clock.ms + 30 * 86_400_000).toISOString(),
    });
    // The article itself is delivered live: it was authorized on a card.
    await f.queue.drain();
    const item = (await f.client.items.list({ botId })).items[0];
    expect(item).toMatchObject({ status: "published", path: "api" });
    expect(item?.url).toMatch(/^https:\/\/fake\.invalid\//);

    const stranger = f.another();
    await signIn(stranger);
    await expect(stranger.grants.list({ botId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(f.client.grants.revoke({ botId, id: randomUUID() })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    f.clock.ms += 60_000;
    const revoked = await f.client.grants.revoke({ botId, id: grant?.id ?? "" });
    expect(revoked.grant.revokedAt).toBe(new Date(f.clock.ms).toISOString());
    expect((await f.client.grants.list({ botId })).grants[0]?.revokedAt).toBe(
      revoked.grant.revokedAt,
    );
  });

  it("never grants a social destination, and ends with its connection", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { connection, destinations } = await connectFake(f, botId);
    const social = destinations.find((entry) => entry.kind === "social");
    const blog = destinations.find((entry) => entry.kind === "cms");
    if (!social || !blog) throw new Error("No destinations");
    const block = await presentPublishCard(f, botId, [post("launch", "x", social.id)]);
    await expect(
      f.client.chat.send({
        botId,
        text: "Go",
        clientNonce: "authorize-social-grant",
        marketingAnswer: {
          blockId: block.id,
          version: 1,
          action: "authorize",
          selectedIds: ["launch"],
          standingGrant: { scope: "cms_drafts", destinationId: social.id, days: 7, cap: 1 },
        },
        marketingCards: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await f.client.grants.list({ botId })).grants).toEqual([]);

    const article = await presentPublishCard(f, botId, [post("article", "cms", blog.id)]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-article",
      marketingAnswer: {
        blockId: article.id,
        version: 1,
        action: "authorize",
        selectedIds: ["article"],
        standingGrant: { scope: "cms_drafts", destinationId: blog.id, days: 7, cap: 1 },
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    expect((await f.client.grants.list({ botId })).grants[0]?.revokedAt).toBeNull();
    await f.client.connections.revoke({ botId, id: connection.id });
    expect((await f.client.grants.list({ botId })).grants[0]?.revokedAt).toBe(
      new Date(f.clock.ms).toISOString(),
    );
  });
});

/**
 * A scripted model. A run offered the propose tools (a scheduled run of the
 * root CMO) makes the calls queued in `script`, in order, and keeps each
 * answer; every other run answers at once. `runs` keeps what each run was
 * asked and offered.
 */
function createScriptedRuntime() {
  const script: { name: string; input: unknown }[] = [];
  const answers: string[] = [];
  const runs: { prompt: string; tools: string[] }[] = [];
  const runtime: AgentRuntime = {
    inference: "standard",
    async *run({ prompt, tools, executeTool }) {
      const offered = tools.map((tool) => tool.name);
      runs.push({ prompt, tools: offered });
      if (offered.includes("propose_post")) {
        for (const call of script.splice(0)) {
          const result = await executeTool(call.name, call.input);
          answers.push(
            result.parts.map((part) => (part.type === "text" ? part.text : "")).join(""),
          );
        }
      }
      yield { type: "done", text: "Sample reply." };
    },
  };
  return { runtime, script, answers, runs };
}

/** The owner's product and site, as placeholders. */
const PRODUCT = "Example Co";
const SITE = "https://example.com/";

/**
 * The CMO onboarded as an owner would: they handed it their site, its brief
 * card names the product, and they confirm a plan (X, Reddit and articles
 * unless `selected` says otherwise), which sets the daily slots in their
 * zone (`timeZone`). Returns the slots by id.
 */
async function onboardCmo(
  f: ReturnType<typeof harness>,
  botId: string,
  selected: readonly string[] = ["x", "reddit", "articles"],
  timeZone = "UTC",
) {
  const at = new Date(f.clock.ms);
  await f.repos.messages.append(botId, (seq) => ({
    id: "site",
    botId,
    seq,
    role: "user",
    blocks: [{ kind: "site", url: SITE }],
    createdAt: at,
  }));
  const brief: MarketingBlock = {
    kind: "marketing",
    id: "sample-brief",
    version: 1,
    card: {
      type: "brief",
      product: PRODUCT,
      audience: "Fictional coastal volunteers",
      promise: "Night logs that keep themselves",
      facts: [],
      voice: "Plain and warm",
      constraints: [],
      assumptions: [],
    },
  };
  const plan: MarketingBlock = {
    kind: "marketing",
    id: "sample-plan",
    version: 1,
    card: {
      type: "plan",
      objective: "A fictional launch for coastal volunteers",
      channels: [
        { id: "x", label: "X", rationale: "Sample audience fit", deliverable: "Launch thread" },
        { id: "reddit", label: "Reddit", rationale: "Sample demand", deliverable: "Helpful reply" },
        { id: "articles", label: "Articles", rationale: "Sample search", deliverable: "Guide" },
      ],
      metric: "Owner-supplied aggregate trial starts",
      budget: "No external spend",
    },
  };
  for (const block of [brief, plan]) {
    await f.repos.messages.append(botId, (seq) => ({
      id: `card-${block.id}`,
      botId,
      seq,
      role: "bot",
      blocks: [structuredClone(block)],
      createdAt: at,
    }));
  }
  await f.client.chat.send({
    botId,
    text: "Confirm",
    clientNonce: "confirm-plan",
    marketingAnswer: {
      blockId: plan.id,
      version: 1,
      action: "confirm",
      selectedIds: [...selected],
      timeZone,
    },
    marketingCards: true,
  });
  expect((await f.settle(botId)).status).toBe("done");
  const { schedules } = await f.client.schedules.list({ botId });
  const slot = (id: string) => {
    const found = schedules.find((schedule) => schedule.slot === id);
    if (!found) throw new Error(`expected the ${id} slot`);
    return found.id;
  };
  return { social: slot("social"), communities: slot("communities"), content: slot("content") };
}

/** The owner's Run now on a slot, a minute on; waits for the run to end. */
async function runSlot(f: ReturnType<typeof harness>, botId: string, scheduleId: string) {
  f.clock.ms += 60_000;
  const { runId } = await f.client.schedules.runNow({ botId, scheduleId });
  expect(runId).toEqual(expect.any(String));
  expect(await f.settle(botId)).toMatchObject({ id: runId, status: "done" });
}

/** A rejected call's code and words, everything the client sees of it. */
async function refusal(call: Promise<unknown>): Promise<{ code: string; seen: string }> {
  return call.then(
    () => {
      throw new Error("expected the call to be refused");
    },
    (error: { code: string; message: string; data?: unknown }) => ({
      code: error.code,
      seen: JSON.stringify({ message: error.message, data: error.data ?? null }),
    }),
  );
}

const CANNOT = "That item can't change that way.";

/** About 500 characters in three paragraphs: more than one X post holds. */
const THREAD = [
  "Lighthouse keepers once logged every passing ship by hand, through the night. The logs were slow to write and slower to read, yet nobody skipped a line, because a missing entry could mean a missing crew.",
  "Our notebook for coastal volunteers keeps that habit and drops the ink. Each sighting takes a tap, the tide table fills itself in, and the morning crew reads the whole night at a glance before the kettle boils.",
  "It works offline on the cliff path and syncs when the signal comes back.",
].join("\n\n");

const xPost = (title: string, body: string) => ({
  name: "propose_post",
  input: { channel: "x", kind: "post", title, body },
});

/** The Feed as this API sends it: the fields older APIs lack are always there. */
async function readFeed(client: AppClient, botId: string) {
  const feed = await client.feed.get({ botId });
  const { needsYou, goingOut } = feed;
  if (!needsYou || !goingOut) throw new Error("expected needsYou and goingOut");
  return { ...feed, needsYou, goingOut };
}

describe("the Feed end to end", () => {
  it("proposes from a scheduled Social run, and one tap sends a long X post as a thread", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    const slots = await onboardCmo(f, botId);

    model.script.push(xPost("Fictional night log thread", THREAD));
    await runSlot(f, botId, slots.social);
    // The slot run proposes into the Feed: it reads the digest, and shows no card.
    const run = model.runs.at(-1);
    expect(run?.prompt).toContain(`${CMO_DIGEST_HEADING}:`);
    expect(run?.tools).toEqual(expect.arrayContaining(["propose_post", "propose_article"]));
    expect(run?.tools).not.toContain("present_marketing");
    expect(model.answers).toEqual([
      expect.stringMatching(/^Proposed \S+; it waits for your owner in the Feed\.$/),
    ]);
    // Nothing is queued until the owner taps.
    expect(f.queue.size).toBe(0);

    const feed = await readFeed(f.client, botId);
    // Every field an older desktop reads is still there, beside the new ones.
    expect(Object.keys(feed).sort()).toEqual([
      "brand",
      "editFreeRate",
      "goingOut",
      "needsYou",
      "runsCap",
      "runsToday",
      "shipped",
      "waiting",
    ]);
    expect(feed.brand).toEqual({ product: PRODUCT, siteUrl: SITE });
    expect(feed).toMatchObject({ waiting: [], goingOut: [], shipped: [], editFreeRate: null });
    expect(feed.needsYou).toHaveLength(1);
    const proposal = feed.needsYou[0];
    if (!proposal) throw new Error("No proposal");
    expect(proposal).toMatchObject({
      kind: "post",
      channel: "x",
      status: "proposed",
      path: "api",
      destinationId: account?.id,
      body: THREAD,
      proposedHash: proposal.bodyHash,
      version: 1,
    });
    expect(proposal).not.toHaveProperty("grantId");
    expect(proposal).not.toHaveProperty("approvedAt");

    f.clock.ms += 60_000;
    const { item: approved } = await f.client.items.approve({
      botId,
      id: proposal.id,
      version: proposal.version,
    });
    expect(approved).toMatchObject({
      status: "authorized",
      approvedAt: new Date(f.clock.ms).toISOString(),
      version: 2,
    });
    expect(f.queue.size).toBe(1);
    const going = await readFeed(f.client, botId);
    expect(going.needsYou).toEqual([]);
    expect(going.goingOut.map((item) => item.id)).toEqual([proposal.id]);
    // An older desktop still sees it on its way, where it always did.
    expect(going.waiting.map((item) => item.id)).toEqual([proposal.id]);

    await f.queue.drain();
    const [head, ...parts] = splitXThread(THREAD);
    expect(parts.length).toBeGreaterThan(0);
    const posts = f.social.inspect().posts;
    expect(posts.map((post) => ({ text: post.text, parts: post.parts }))).toEqual([
      { text: head, parts },
    ]);
    const shipped = await readFeed(f.client, botId);
    expect(shipped.goingOut).toEqual([]);
    expect(shipped.shipped).toMatchObject([
      { id: proposal.id, status: "published", remoteId: posts[0]?.remoteId },
    ]);
    expect(shipped.shipped[0]).not.toHaveProperty("failure");
    // Approved as the bot wrote it.
    expect(shipped.editFreeRate).toBe(1);
  });

  it("takes the owner's edit into what goes out, the Voice page and the edit-free rate", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId, spaceId } = await signIn(f.client);
    if (!spaceId) throw new Error("expected the template Space");
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    const asWritten = "A fictional note for volunteers: the night log now opens offline.";
    const toEdit = "Tide tables are easy to misread at dawn, so ours print the next turn in bold.";
    model.script.push(
      xPost("Fictional offline note", asWritten),
      xPost("Fictional tide note", toEdit),
    );
    await runSlot(f, botId, slots.social);
    const { needsYou } = await readFeed(f.client, botId);
    const kept = needsYou.find((item) => item.body === asWritten);
    const changing = needsYou.find((item) => item.body === toEdit);
    if (!kept || !changing) throw new Error("expected both proposals");

    const ownWords =
      "Misreading the tide at dawn is how kit gets wet. Ours prints the next turn in bold.";
    const { item: edited } = await f.client.items.edit({
      botId,
      id: changing.id,
      version: changing.version,
      body: `  ${ownWords}  `,
    });
    expect(edited).toMatchObject({
      status: "proposed",
      body: ownWords,
      proposedHash: changing.bodyHash,
      version: changing.version + 1,
    });
    expect(edited.bodyHash).not.toBe(changing.bodyHash);
    // The edit is a line on the Voice page, for the next draft.
    const voice = (await f.client.pages.list({ spaceId })).pages.find(
      (page) => page.role === "voice",
    );
    if (!voice) throw new Error("expected the Voice page");
    const { page } = await f.client.pages.get({ spaceId, pageId: voice.id });
    expect(page.body).toContain("x/Fictional tide note");

    for (const item of [kept, edited]) {
      await f.client.items.approve({ botId, id: item.id, version: item.version });
    }
    await f.queue.drain();
    expect(
      f.social
        .inspect()
        .posts.map((post) => post.text)
        .sort(),
    ).toEqual([asWritten, ownWords].sort());
    const feed = await readFeed(f.client, botId);
    expect(feed.shipped.map((item) => item.status)).toEqual(["published", "published"]);
    // One of two went out as the bot wrote it.
    expect(feed.editFreeRate).toBe(0.5);
  });

  it("publishes an approved article live on the CMS as HTML, following its page until then", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId, spaceId } = await signIn(f.client);
    if (!spaceId) throw new Error("expected the template Space");
    const { destinations } = await connectFake(f, botId);
    const blog = destinations.find((entry) => entry.kind === "cms");
    const slots = await onboardCmo(f, botId);
    const { page } = await f.client.pages.create({
      spaceId,
      parentId: cmoPageId(spaceId, "media"),
      title: "Fictional lighthouses",
      body: "# Fictional lighthouses\n\nKeepers wrote every ship down.",
    });

    model.script.push({ name: "propose_article", input: { pageId: page.id } });
    await runSlot(f, botId, slots.content);
    expect(model.answers).toEqual([expect.stringMatching(/^Proposed \S+;/)]);
    const proposal = (await readFeed(f.client, botId)).needsYou[0];
    expect(proposal).toMatchObject({
      kind: "article",
      channel: "cms",
      status: "proposed",
      path: "api",
      destinationId: blog?.id,
      pageId: page.id,
      revision: page.revision,
    });
    if (!proposal) throw new Error("No proposal");
    // An article is edited on its page, not in the Feed.
    expect(
      (
        await refusal(
          f.client.items.edit({ ...proposal, botId, body: "A fictional rewrite of the article." }),
        )
      ).code,
    ).toBe("BAD_REQUEST");

    // The owner rewrites the page before publishing: the proposal follows it.
    const rewritten = [
      "# Fictional lighthouses",
      "",
      "Keepers wrote **every** ship down. A <script>alert(1)</script> never ran on a cliff.",
      "",
      "- Ink",
      "- Tide tables",
      "",
      "Read more in [the archive](https://example.org/archive).",
    ].join("\n");
    const saved = await f.client.pages.update({
      spaceId,
      pageId: page.id,
      revision: page.revision,
      body: rewritten,
    });
    const followed = (await readFeed(f.client, botId)).needsYou[0];
    expect(followed).toMatchObject({
      id: proposal.id,
      status: "proposed",
      revision: saved.page.revision,
      body: rewritten,
      version: proposal.version + 1,
    });
    if (!followed) throw new Error("No proposal");
    // The version the owner saw before the save is spent.
    expect((await refusal(f.client.items.approve({ ...proposal, botId }))).code).toBe("CONFLICT");

    const { item } = await f.client.items.approve({
      botId,
      id: followed.id,
      version: followed.version,
    });
    expect(item.status).toBe("authorized");
    await f.queue.drain();
    const pages = f.cms.inspect().pages;
    expect(pages).toHaveLength(1);
    // Live, not a draft: the owner's tap is the approval, no grant was used.
    expect(pages[0]?.status).toBe("publish");
    expect(pages[0]?.article.title).toBe("Fictional lighthouses");
    expect(pages[0]?.article.body).toBe(
      [
        "<p>Keepers wrote <strong>every</strong> ship down. A &lt;script&gt;alert(1)&lt;/script&gt; never ran on a cliff.</p>",
        "<ul><li>Ink</li><li>Tide tables</li></ul>",
        '<p>Read more in <a href="https://example.org/archive" rel="noopener">the archive</a>.</p>',
      ].join("\n"),
    );
    const shipped = (await readFeed(f.client, botId)).shipped[0];
    expect(shipped).toMatchObject({ id: proposal.id, status: "published", url: pages[0]?.url });
    expect(shipped).not.toHaveProperty("grantId");
  });

  it("renames the article a page proposed when the owner renames the page", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId, spaceId } = await signIn(f.client);
    if (!spaceId) throw new Error("expected the template Space");
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    const { page } = await f.client.pages.create({
      spaceId,
      parentId: cmoPageId(spaceId, "media"),
      title: "Fictional lighthouses",
      body: "# Fictional lighthouses\n\nKeepers wrote every ship down.",
    });
    model.script.push({ name: "propose_article", input: { pageId: page.id } });
    await runSlot(f, botId, slots.content);
    expect((await readFeed(f.client, botId)).needsYou[0]?.title).toBe("Fictional lighthouses");

    // The owner renames the page, its heading with it: the proposal takes the new name.
    const renamed = "Fictional lighthouses of the north";
    const saved = await f.client.pages.update({
      spaceId,
      pageId: page.id,
      revision: page.revision,
      title: renamed,
      body: `# ${renamed}\n\nKeepers wrote every ship down.`,
    });
    const followed = (await readFeed(f.client, botId)).needsYou[0];
    expect(followed).toMatchObject({ title: renamed, revision: saved.page.revision });
    if (!followed) throw new Error("No proposal");
    await f.client.items.approve({ botId, id: followed.id, version: followed.version });
    await f.queue.drain();
    // Published under the page's name, which is said once: the heading is not repeated.
    const [published] = f.cms.inspect().pages;
    expect(published?.article.title).toBe(renamed);
    expect(published?.article.body).toBe("<p>Keepers wrote every ship down.</p>");
  });

  it("leaves Reddit to the owner, ready to post, and makes nothing for Hacker News", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId } = await signIn(f.client);
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    const comment = {
      channel: "reddit",
      kind: "comment",
      title: "Fictional answer on night logs",
      rule: "Self-promotion only with a disclosure.",
    };
    model.script.push(
      {
        name: "propose_post",
        input: {
          ...comment,
          community: "r/fictional_harbor",
          body: "I work on Example Co, a notebook for coastal volunteers. It keeps the night log offline and syncs later; happy to answer questions about the tide import.",
          // Pasted as a link: stored as Reddit's own id.
          inReplyTo: "https://www.reddit.com/r/fictional_harbor/comments/abc123/fictional_title/",
        },
      },
      {
        name: "propose_post",
        input: {
          ...comment,
          community: "r/fictional_boats",
          body: "Example Co keeps a night log offline and syncs it later, which might help here.",
          inReplyTo: "def456",
        },
      },
      {
        name: "propose_post",
        input: { channel: "hacker_news", kind: "post", title: "Show HN", body: "Fictional." },
      },
    );
    await runSlot(f, botId, slots.communities);
    expect(model.answers[0]).toMatch(/^Ready for your owner to post: \S+\.$/);
    // The product named without saying who wrote it is sent back to the model.
    expect(model.answers[1]).toContain(`names ${PRODUCT} without saying you work on it`);
    expect(model.answers[2]).toMatch(/^Invalid propose_post input/);

    const feed = await readFeed(f.client, botId);
    expect(feed.needsYou).toHaveLength(1);
    const ready = feed.needsYou[0];
    if (!ready) throw new Error("No item");
    expect(ready).toMatchObject({
      channel: "reddit",
      kind: "comment",
      status: "waiting",
      path: "handoff",
      community: "r/fictional_harbor",
      rule: comment.rule,
      inReplyTo: "abc123",
    });
    expect(ready).not.toHaveProperty("destinationId");
    // An older desktop lists it too: it waits on the owner.
    expect(feed.waiting.map((item) => item.id)).toEqual([ready.id]);
    // No one tap posts it: the owner does, then says so.
    const refused = await refusal(f.client.items.approve({ ...ready, botId }));
    expect(refused).toEqual({ code: "BAD_REQUEST", seen: expect.stringContaining(CANNOT) });
    const { item } = await f.client.items.markPosted({
      botId,
      id: ready.id,
      version: ready.version,
      url: "https://www.reddit.com/r/fictional_harbor/comments/abc123/fictional_title/ghi789/",
    });
    expect(item).toMatchObject({ status: "published", remoteId: "abc123/ghi789" });
    expect(f.social.inspect().posts).toEqual([]);
  });

  it("refuses what can't change that way, a stale version and a stranger, never echoing a body", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId } = await signIn(f.client);
    const { connection } = await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    const first = "A fictional first note: night logs that open offline on the cliff path.";
    const second = "A fictional second note about kettles, tide tables and the morning crew.";
    model.script.push(xPost("Fictional first", first), xPost("Fictional second", second));
    await runSlot(f, botId, slots.social);
    const { needsYou } = await readFeed(f.client, botId);
    const one = needsYou.find((item) => item.body === first);
    const two = needsYou.find((item) => item.body === second);
    if (!one || !two) throw new Error("expected both proposals");
    const target = { botId, id: one.id, version: one.version };

    // A version the owner never saw, an unknown item, another bot's and a stranger's.
    expect((await refusal(f.client.items.approve({ ...target, version: 2 }))).code).toBe(
      "CONFLICT",
    );
    expect(
      (await refusal(f.client.items.edit({ ...target, version: 2, body: "Fictional." }))).code,
    ).toBe("CONFLICT");
    expect((await refusal(f.client.items.approve({ ...target, id: randomUUID() }))).code).toBe(
      "NOT_FOUND",
    );
    const { bot: other } = await f.client.bots.create({ name: "Other" });
    expect((await refusal(f.client.items.approve({ ...target, botId: other.id }))).code).toBe(
      "NOT_FOUND",
    );
    const stranger = f.another();
    await signIn(stranger);
    expect((await refusal(stranger.items.approve(target))).code).toBe("NOT_FOUND");
    expect((await refusal(stranger.items.edit({ ...target, body: "Fictional." }))).code).toBe(
      "NOT_FOUND",
    );
    // An edit past the limit is refused on its shape, without its words.
    const marker = "Fictional overlong marker";
    const overlong = await refusal(
      f.client.items.edit({ ...target, body: `${marker} `.repeat(200) }),
    );
    expect(overlong.code).toBe("BAD_REQUEST");
    expect(overlong.seen).not.toContain(marker);
    expect(f.queue.size).toBe(0);

    // Once on its way, it is neither approved again nor edited.
    const { item: approved } = await f.client.items.approve(target);
    const moved = { botId, id: approved.id, version: approved.version };
    for (const call of [
      f.client.items.approve(moved),
      f.client.items.edit({ ...moved, body: "A fictional late change." }),
    ]) {
      const refused = await refusal(call);
      expect(refused.code).toBe("BAD_REQUEST");
      expect(refused.seen).toContain(CANNOT);
      expect(refused.seen).not.toContain(first);
    }
    expect(f.queue.size).toBe(1);

    // Its account went: the tap hands it to the owner instead of queueing it.
    await f.client.connections.revoke({ botId, id: connection.id });
    const { item: handed } = await f.client.items.approve({
      botId,
      id: two.id,
      version: two.version,
    });
    expect(handed).toMatchObject({ status: "waiting", path: "handoff" });
    expect(handed).not.toHaveProperty("destinationId");
    expect(handed).not.toHaveProperty("approvedAt");
    expect(f.queue.size).toBe(1);
    const again = await refusal(
      f.client.items.approve({ botId, id: handed.id, version: handed.version }),
    );
    expect(again).toEqual({ code: "BAD_REQUEST", seen: expect.stringContaining(CANNOT) });
    expect(again.seen).not.toContain(second);
  });
});

/** The ledger scan a restarted API runs: a fresh in-process queue over the same store, timers parked. */
function restartedQueue(f: ReturnType<typeof harness>) {
  return createInProcessQueue({
    handlers: JOB_HANDLERS,
    deps: f.jobDeps,
    tick: 2 ** 30,
    log: () => {},
  });
}

/** The bot's next run after `previous` once it has ended, however it was started. */
async function nextRun(f: ReturnType<typeof harness>, botId: string, previous: string | undefined) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const run = await f.repos.runs.findLatestByBot(botId);
    if (run && run.id !== previous && run.status !== "queued" && run.status !== "running") {
      return run;
    }
    await sleep(5);
  }
  throw new Error("No new run ended");
}

describe("the Feed's deliveries", () => {
  it("proposes from a Social slot that fires on its own at its time", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime, scheduleTickMs: 20 });
    const { botId } = await signIn(f.client);
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId, ["x"]);
    const confirmed = await f.repos.runs.findLatestByBot(botId);
    const { schedules } = await f.client.schedules.list({ botId });
    const dueAt = schedules.find((schedule) => schedule.id === slots.social)?.nextRunAt;
    if (!dueAt) throw new Error("expected the Social slot to be scheduled");
    const body = "A fictional morning note: the night log opened offline before the tide turned.";
    model.script.push(xPost("Fictional morning note", body));
    const offered = model.runs.length;

    // The owner's morning: Social is due now; Measure was due long enough ago to be missed.
    f.clock.ms = Date.parse(dueAt);
    expect(await nextRun(f, botId, confirmed?.id)).toMatchObject({ status: "done" });
    expect(model.runs).toHaveLength(offered + 1);
    const run = model.runs.at(-1);
    expect(run?.prompt).toContain(`${CMO_DIGEST_HEADING}:`);
    expect(run?.tools).toContain("propose_post");
    expect(run?.tools).not.toContain("present_marketing");
    expect(model.answers).toEqual([expect.stringMatching(/^Proposed \S+;/)]);

    const { needsYou } = await readFeed(f.client, botId);
    expect(needsYou).toMatchObject([{ channel: "x", status: "proposed", path: "api", body }]);
    expect(f.queue.size).toBe(0);
    const outcomes = Object.fromEntries(
      (await f.client.schedules.list({ botId })).schedules.map((schedule) => [
        schedule.slot,
        schedule.lastOutcome,
      ]),
    );
    expect(outcomes).toMatchObject({ social: "ran", measure: "missed" });
  });

  it("sends at its time, and a restart that lost the job is repaired by the next scan, posting once", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId } = await signIn(f.client);
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    const later = new Date(f.clock.ms + 3 * 60 * 60_000).toISOString();
    const atOnce = "A fictional note that goes out at once: the night log syncs on the cliff path.";
    const timed = "A fictional reminder that waits for the evening crew and their kettle.";
    model.script.push(xPost("Fictional at once", atOnce), {
      name: "propose_post",
      input: {
        channel: "x",
        kind: "post",
        title: "Fictional later",
        body: timed,
        scheduledFor: later,
      },
    });
    await runSlot(f, botId, slots.social);
    const { needsYou } = await readFeed(f.client, botId);
    const first = needsYou.find((item) => item.body === atOnce);
    const second = needsYou.find((item) => item.body === timed);
    if (!first || !second) throw new Error("expected both proposals");
    expect(second.scheduledFor).toBe(later);
    for (const item of [first, second]) {
      await f.client.items.approve({ botId, id: item.id, version: item.version });
    }
    // Both deliveries were queued; the process restarts before either runs.
    expect(f.queue.size).toBe(2);

    const restarted = restartedQueue(f);
    try {
      // Not yet: a job queued a moment ago may still be on its way.
      await restarted.scan();
      expect(restarted.size).toBe(0);
      f.clock.ms += MARKETING_DELIVERY_RESCAN_MS;
      await restarted.scan();
      expect(restarted.size).toBe(1);
      await restarted.drain();
      expect(f.social.inspect().posts.map((entry) => entry.text)).toEqual([atOnce]);
      // The timed one waits for its time, restart or not.
      expect((await readFeed(f.client, botId)).goingOut.map((item) => item.id)).toEqual([
        second.id,
      ]);
      f.clock.ms = Date.parse(later);
      await restarted.scan();
      expect(restarted.size).toBe(1);
      await restarted.drain();
    } finally {
      restarted.stop();
    }
    expect(
      f.social
        .inspect()
        .posts.map((entry) => entry.text)
        .sort(),
    ).toEqual([atOnce, timed].sort());

    // The jobs the old process queued run after all, and post nothing more.
    await f.queue.drain();
    expect(f.social.inspect().posts).toHaveLength(2);
    const feed = await readFeed(f.client, botId);
    expect(feed.goingOut).toEqual([]);
    expect(feed.shipped.map((item) => item.status)).toEqual(["published", "published"]);
  });

  it("keeps the head of a thread that broke midway as its receipt, and never posts it again", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId } = await signIn(f.client);
    await connectFake(f, botId);
    const slots = await onboardCmo(f, botId);
    model.script.push(xPost("Fictional night log thread", THREAD));
    await runSlot(f, botId, slots.social);
    const proposal = (await readFeed(f.client, botId)).needsYou[0];
    if (!proposal) throw new Error("No proposal");
    await f.client.items.approve({ botId, id: proposal.id, version: proposal.version });

    f.breakThread();
    await f.queue.drain();
    const [head] = splitXThread(THREAD);
    const posts = f.social.inspect().posts;
    expect(posts.map((entry) => entry.text)).toEqual([head]);
    const feed = await readFeed(f.client, botId);
    expect(feed.goingOut).toEqual([]);
    const shipped = feed.shipped[0];
    // Published under the head's id, with the reason the rest did not go out.
    expect(shipped).toMatchObject({
      id: proposal.id,
      status: "published",
      remoteId: posts[0]?.remoteId,
      failure: "provider",
    });
    if (!shipped) throw new Error("No receipt");

    // Nothing sends it again: Try again has no failed item, and the scan no delivery.
    expect(
      (await refusal(f.client.items.retry({ botId, id: shipped.id, version: shipped.version })))
        .code,
    ).toBe("CONFLICT");
    const restarted = restartedQueue(f);
    try {
      f.clock.ms += MARKETING_DELIVERY_RESCAN_MS;
      await restarted.scan();
      expect(restarted.size).toBe(0);
    } finally {
      restarted.stop();
    }
    await f.queue.drain();
    expect(f.social.inspect().posts).toHaveLength(1);
  });

  it("publishes a Feed-approved article live without using the drafts grant a grant draft uses", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime });
    const { botId, spaceId } = await signIn(f.client);
    if (!spaceId) throw new Error("expected the template Space");
    const { destinations } = await connectFake(f, botId);
    const blog = destinations.find((entry) => entry.kind === "cms");
    if (!blog) throw new Error("No blog");
    const slots = await onboardCmo(f, botId);
    // The owner granted drafts at the blog on a card; the card's own article goes live.
    const card = await presentPublishCard(f, botId, [post("article", "cms", blog.id)]);
    await f.client.chat.send({
      botId,
      text: "Go",
      clientNonce: "authorize-with-grant",
      marketingAnswer: {
        blockId: card.id,
        version: 1,
        action: "authorize",
        selectedIds: ["article"],
        standingGrant: { scope: "cms_drafts", destinationId: blog.id, days: 30, cap: 5 },
      },
      marketingCards: true,
    });
    expect((await f.settle(botId)).status).toBe("done");
    await f.queue.drain();
    const [grant] = (await f.client.grants.list({ botId })).grants;
    if (!grant) throw new Error("No grant");
    expect(grant.usedToday).toBe(0);

    const { page: proposed } = await f.client.pages.create({
      spaceId,
      parentId: cmoPageId(spaceId, "media"),
      title: "Fictional harbor guide",
      body: "# Fictional harbor guide\n\nWhere the keepers moored their boats, and why the old wall leans.",
    });
    const { page: drafted } = await f.client.pages.create({
      spaceId,
      parentId: cmoPageId(spaceId, "media"),
      title: "Fictional tide guide",
      body: "# Fictional tide guide\n\nHow volunteers read the turn of the tide from the cliff path at dusk.",
    });
    model.script.push(
      { name: "propose_article", input: { pageId: proposed.id } },
      { name: "publish_draft", input: { pageId: drafted.id } },
    );
    await runSlot(f, botId, slots.content);
    expect(model.answers).toEqual([
      expect.stringMatching(/^Proposed \S+;/),
      expect.stringMatching(/^Queued as a draft: item \S+/),
    ]);
    // The grant covered the draft alone.
    expect((await f.client.grants.list({ botId })).grants[0]?.usedToday).toBe(1);

    const proposal = (await readFeed(f.client, botId)).needsYou.find(
      (item) => item.pageId === proposed.id,
    );
    if (!proposal) throw new Error("No proposal");
    expect(proposal).toMatchObject({ status: "proposed", path: "api", destinationId: blog.id });
    expect(proposal).not.toHaveProperty("grantId");
    await f.client.items.approve({ botId, id: proposal.id, version: proposal.version });
    await f.queue.drain();

    expect(
      Object.fromEntries(f.cms.inspect().pages.map((page) => [page.article.title, page.status])),
    ).toEqual({
      "Fictional article": "publish",
      "Fictional harbor guide": "publish",
      "Fictional tide guide": "draft",
    });
    // The owner's tap used no slot of the grant.
    expect((await f.client.grants.list({ botId })).grants[0]?.usedToday).toBe(1);
    const { items } = await f.client.items.list({ botId });
    const byPage = (pageId: string) => items.find((item) => item.pageId === pageId);
    expect(byPage(drafted.id)).toMatchObject({ status: "draft", grantId: grant.id });
    expect(byPage(drafted.id)).not.toHaveProperty("approvedAt");
    expect(byPage(proposed.id)).toMatchObject({
      status: "published",
      approvedAt: expect.any(String),
    });
    expect(byPage(proposed.id)).not.toHaveProperty("grantId");
  });
});

const NEW_YORK = "America/New_York";
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A critic that answers PASS to every copy: the explicit pass autopilot asks for. */
const PASSING_CRITIC: Critic = { review: async () => ({ verdict: "pass" }) };

/** X on its own within the defaults: 2 a day, each waits 2 h, up to $5 in fees. */
const xMandate = (destinationId: string) => ({
  scope: "x_posts" as const,
  destinationId,
  cap: 2,
  holdMinutes: 120,
  feeCapMillicents: 500_000,
});

const xRow = (view: AutopilotView) => view.rows.find((row) => row.scope === "x_posts");

/** When an item goes out, or went out. */
const sendTime = (item: WireMarketingItem) =>
  Date.parse(item.publishedAt ?? item.scheduledFor ?? "");

/** A ledger row as the gate or a delivery left it, for the moves that need one in place. */
async function seedItem(
  f: ReturnType<typeof harness>,
  botId: string,
  overrides: Partial<MarketingItem> & Pick<MarketingItem, "body">,
): Promise<MarketingItem> {
  const at = new Date(f.clock.ms);
  const hash = marketingBodyHash(overrides.body);
  const item: MarketingItem = {
    id: randomUUID(),
    botId,
    kind: "post",
    channel: "x",
    status: "proposed",
    path: "api",
    title: "Fictional seeded note",
    bodyHash: hash,
    proposedHash: hash,
    checks: [],
    metrics: [],
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
  await f.repos.marketingItems.create(item);
  return item;
}

const FIRST =
  "The night log now opens offline on the cliff path, so the morning crew reads it at once.";
const SECOND =
  "Tide tables print the next turn in bold, which keeps kit dry when the light is low.";
const THIRD =
  "Volunteers can tag a passing ship with one tap and add the bearing later from the hut.";
const EDITED =
  "Tag a passing ship with one tap; the bearing can wait until you are back in the hut.";
const FOURTH = "Our keepers asked for a quieter screen at night, so the log now dims after dusk.";
const FIFTH = "A short guide for new volunteers: where the log lives, and who reads it each dawn.";

describe("autopilot end to end", () => {
  it("holds the first post, then posts on its own within the limits, and the owner stays in charge", async () => {
    const model = createScriptedRuntime();
    const f = harness({ runtime: model.runtime, critic: PASSING_CRITIC });
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    if (!account) throw new Error("No account");
    const slots = await onboardCmo(f, botId, ["x"], NEW_YORK);

    // 1. One Allow for X.
    const allowed = await f.client.autopilot.allow({
      botId,
      mandates: [xMandate(account.id)],
      consentVersion: CONSENT_VERSION,
    });
    expect(allowed.settings).toMatchObject({ timeZone: NEW_YORK, quietFrom: 1260, quietTo: 480 });
    expect(xRow(allowed)).toMatchObject({
      state: "on",
      firstPostNeeded: true,
      mandate: {
        scope: "x_posts",
        destinationId: account.id,
        cap: 2,
        holdMinutes: 120,
        minGapMinutes: 180,
        feeCapMillicents: 500_000,
        consentVersion: CONSENT_VERSION,
        expiresAt: iso(f.clock.ms + 30 * DAY_MS),
        revokedAt: null,
      },
    });
    const mandateId = xRow(allowed)?.mandate?.id;
    if (!mandateId) throw new Error("No mandate");

    // 2. A Social run proposes two posts; both wait for the owner's first tap.
    model.script.push(xPost("Fictional first note", FIRST), xPost("Fictional second note", SECOND));
    await runSlot(f, botId, slots.social);
    expect(model.answers).toEqual([
      expect.stringMatching(/^Proposed \S+; it waits for your owner \(First post\)\.$/),
      expect.stringMatching(/^Proposed \S+; it waits for your owner \(First post\)\.$/),
    ]);
    let feed = await readFeed(f.client, botId);
    expect(feed.goingOut).toEqual([]);
    expect(feed.needsYou.map((item) => [item.status, item.needs])).toEqual([
      ["proposed", "first_post"],
      ["proposed", "first_post"],
    ]);
    const first = feed.needsYou.find((item) => item.body === FIRST);
    const second = feed.needsYou.find((item) => item.body === SECOND);
    if (!first || !second) throw new Error("expected both proposals");
    f.clock.ms += MINUTE_MS;
    await f.client.items.approve({ botId, id: first.id, version: first.version });
    await f.queue.drain();
    feed = await readFeed(f.client, botId);
    expect(feed.shipped).toMatchObject([
      { id: first.id, status: "published", approvedAt: iso(f.clock.ms) },
    ]);
    expect(xRow(await f.client.autopilot.get({ botId }))?.firstPostNeeded).toBe(false);

    // 3. The next Social run re-gates the other at its start and proposes one more.
    const before = f.clock.ms;
    model.script.push(xPost("Fictional third note", THIRD));
    await runSlot(f, botId, slots.social);
    expect(model.answers.at(-1)).toMatch(
      /^Scheduled \S+; it goes out .+ unless your owner stops it\.$/,
    );
    feed = await readFeed(f.client, botId);
    expect(feed.needsYou).toEqual([]);
    const queued = [...feed.goingOut].sort((a, b) => sendTime(a) - sendTime(b));
    expect(queued.map((item) => item.body).sort()).toEqual([SECOND, THIRD].sort());
    for (const item of queued) {
      expect(item).toMatchObject({ status: "scheduled", grantId: mandateId });
      expect(item.proposedHash).toBe(item.bodyHash);
      expect(item).not.toHaveProperty("approvedAt");
      expect(item).not.toHaveProperty("needs");
      // Each waits its hold in Going out, and never goes out in quiet hours.
      expect(sendTime(item) - before).toBeGreaterThanOrEqual(120 * MINUTE_MS);
      const minute = localMinuteOfDay(new Date(sendTime(item)), NEW_YORK);
      expect(minute >= 8 * 60 && minute < 21 * 60).toBe(true);
    }
    // With the owner's own post: three hours apart, at most two on a New York day.
    const sends = [...feed.shipped, ...queued].map(sendTime).sort((a, b) => a - b);
    for (let index = 1; index < sends.length; index += 1) {
      expect((sends[index] ?? 0) - (sends[index - 1] ?? 0)).toBeGreaterThanOrEqual(180 * MINUTE_MS);
    }
    const perDay = new Map<string, number>();
    for (const at of sends) {
      const day = localDateKey(new Date(at), NEW_YORK);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(2);
    expect(f.social.inspect().posts).toHaveLength(1);
    const [early, late] = queued;
    if (!early || !late) throw new Error("expected two queued posts");

    // 4. Stop one: back in Needs you, held "You stopped it".
    f.clock.ms += MINUTE_MS;
    const { item: stopped } = await f.client.items.stop({
      botId,
      id: late.id,
      version: late.version,
    });
    expect(stopped).toMatchObject({
      status: "proposed",
      needs: "stopped",
      stoppedAt: iso(f.clock.ms),
      grantId: mandateId,
    });
    expect(stopped).not.toHaveProperty("scheduledFor");

    // 5. Edit the other: still in Going out, at its time.
    const { item: kept } = await f.client.items.edit({
      botId,
      id: early.id,
      version: early.version,
      body: EDITED,
    });
    expect(kept).toMatchObject({
      status: "scheduled",
      scheduledFor: early.scheduledFor,
      grantId: mandateId,
      body: EDITED,
      proposedHash: early.bodyHash,
    });
    feed = await readFeed(f.client, botId);
    expect(feed.goingOut.map((item) => item.id)).toEqual([early.id]);
    expect(feed.needsYou.map((item) => [item.id, item.needs])).toEqual([[late.id, "stopped"]]);

    // 6. At its time it goes out on its own: under the mandate, never as the owner's approval.
    f.clock.ms = sendTime(early);
    await f.queue.drain();
    feed = await readFeed(f.client, botId);
    const sent = feed.shipped.find((item) => item.id === early.id);
    expect(sent).toMatchObject({
      status: "published",
      body: EDITED,
      grantId: mandateId,
      proposedHash: early.bodyHash,
      chargedMillicents: X_POST_MILLICENTS,
      publishedAt: iso(f.clock.ms),
    });
    expect(sent).not.toHaveProperty("approvedAt");
    expect(f.social.inspect().posts.map((post) => post.text)).toEqual([FIRST, EDITED]);
    if (!sent?.remoteId) throw new Error("No receipt");

    // 7. Take it down: deleted on X, and an owner's take down pauses nothing.
    f.clock.ms += MINUTE_MS;
    const { item: down } = await f.client.items.takeDown({
      botId,
      id: sent.id,
      version: sent.version,
    });
    expect(down).toMatchObject({ status: "removed", takenDownAt: iso(f.clock.ms) });
    expect(f.deleted).toEqual([sent.remoteId]);
    const afterTakeDown = xRow(await f.client.autopilot.get({ botId }));
    expect(afterTakeDown?.state).toBe("on");
    expect(afterTakeDown?.mandate).not.toHaveProperty("pauseReason");

    // 8. Next morning two more queue and one goes out; a day on, X's own API says it is gone.
    f.clock.ms = Date.parse("2026-03-03T11:00:00.000Z");
    model.script.push(xPost("Fictional fourth note", FOURTH), xPost("Fictional fifth note", FIFTH));
    await runSlot(f, botId, slots.social);
    const next = [...(await readFeed(f.client, botId)).goingOut].sort(
      (a, b) => sendTime(a) - sendTime(b),
    );
    expect(next.map((item) => item.body)).toEqual([FOURTH, FIFTH]);
    const [fourth, fifth] = next;
    if (!fourth || !fifth) throw new Error("expected two queued posts");
    f.clock.ms = sendTime(fourth);
    await f.queue.drain();
    const live = (await readFeed(f.client, botId)).shipped.find((item) => item.id === fourth.id);
    if (live?.status !== "published" || !live.remoteId) throw new Error("expected it out");
    f.gone.add(live.remoteId);
    f.clock.ms = sendTime(live) + DAY_MS;
    await JOB_HANDLERS["measure.item"](f.jobDeps, { botId, itemId: live.id });
    const paused = xRow(await f.client.autopilot.get({ botId }));
    expect(paused).toMatchObject({ state: "paused", mandate: { pauseReason: "removed" } });
    feed = await readFeed(f.client, botId);
    expect(feed.shipped.find((item) => item.id === live.id)?.status).toBe("removed");
    expect(feed.goingOut).toEqual([]);
    expect(feed.needsYou.find((item) => item.id === fifth.id)).toMatchObject({
      status: "proposed",
      needs: "paused",
    });

    // 9. Resume re-gates what the pause returned, with its hold again.
    const resumed = await f.client.autopilot.resume({ botId, scope: "x_posts" });
    expect(xRow(resumed)?.state).toBe("on");
    feed = await readFeed(f.client, botId);
    expect(feed.goingOut.map((item) => [item.id, item.status, item.grantId])).toEqual([
      [fifth.id, "scheduled", mandateId],
    ]);
    expect(sendTime(feed.goingOut[0] as WireMarketingItem) - f.clock.ms).toBeGreaterThanOrEqual(
      120 * MINUTE_MS,
    );
    // What the owner stopped stays theirs.
    expect(feed.needsYou.find((item) => item.id === late.id)?.needs).toBe("stopped");

    // 10. Turn off: what was queued comes back to the owner with no chip.
    const off = await f.client.autopilot.turnOff({ botId, scope: "x_posts" });
    expect(xRow(off)?.state).toBe("off");
    feed = await readFeed(f.client, botId);
    expect(feed.goingOut).toEqual([]);
    const returned = feed.needsYou.find((item) => item.id === fifth.id);
    expect(returned).toMatchObject({ status: "proposed" });
    expect(returned).not.toHaveProperty("needs");
    expect(returned).not.toHaveProperty("scheduledFor");

    // 11. A mandate is never one of the standing grants older desktops list.
    expect((await f.client.grants.list({ botId })).grants).toEqual([]);
    // And the Feed carries exactly the fields it always did.
    expect(Object.keys(feed).sort()).toEqual([
      "brand",
      "editFreeRate",
      "goingOut",
      "needsYou",
      "runsCap",
      "runsToday",
      "shipped",
      "waiting",
    ]);
  });
});

describe("autopilot's owner actions", () => {
  it("refuses an Allow it can't stand behind with fixed words, storing nothing", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    const blog = destinations.find((entry) => entry.kind === "cms");
    if (!account || !blog) throw new Error("No destinations");
    await onboardCmo(f, botId, ["x"]);
    const allow = (mandate: Record<string, unknown>, consentVersion: number = CONSENT_VERSION) =>
      refusal(
        f.client.autopilot.allow({
          botId,
          mandates: [{ ...xMandate(account.id), ...mandate }],
          consentVersion,
        } as Parameters<typeof f.client.autopilot.allow>[0]),
      );
    const unknown = `${randomUUID()}:account`;
    const refusedWith = {
      code: "MANDATE_REFUSED",
      seen: JSON.stringify({ message: autopilotErrors.MANDATE_REFUSED.message, data: null }),
    };
    // A destination that isn't connected, or doesn't take X posts: which one is never said.
    expect(await allow({ destinationId: unknown })).toEqual(refusedWith);
    expect(await allow({ destinationId: blog.id })).toEqual(refusedWith);
    // Connections are per bot: the owner's other bot's X account is not this bot's.
    const { bot: sibling } = await f.client.bots.create({ name: "Sibling" });
    const siblingAccount = (await connectFake(f, sibling.id)).destinations.find(
      (entry) => entry.kind === "social",
    );
    if (!siblingAccount) throw new Error("No sibling account");
    expect(await allow({ destinationId: siblingAccount.id })).toEqual(refusedWith);
    expect(await f.repos.standingGrants.listByBot(sibling.id)).toEqual([]);
    // Outside the rules: refused on its shape.
    for (const mandate of [
      { cap: 6 },
      { holdMinutes: 45 },
      { feeCapMillicents: 300_000 },
      { feeCapMillicents: undefined },
    ]) {
      expect((await allow(mandate)).code).toBe("BAD_REQUEST");
    }
    expect((await allow({}, CONSENT_VERSION + 1)).code).toBe("BAD_REQUEST");
    // The X skill turned off.
    await f.client.skills.update({ botId, skillId: "x", enabled: false });
    expect(await allow({})).toEqual(refusedWith);
    expect(await f.repos.standingGrants.listByBot(botId)).toEqual([]);
    // With X's skill off the card has no X row at all; nothing is on.
    const { rows } = await f.client.autopilot.get({ botId });
    expect(rows.filter((row) => row.state !== "off")).toEqual([]);

    // A server with no connections hub allows nothing.
    const bare = harness({ hub: false });
    const { botId: bareBot } = await signIn(bare.client);
    const refused = await refusal(
      bare.client.autopilot.allow({
        botId: bareBot,
        mandates: [xMandate(unknown)],
        consentVersion: CONSENT_VERSION,
      }),
    );
    expect(refused).toEqual(refusedWith);
  });

  it("changes quiet hours and the AI line only at the version the owner saw, and pauses the bot", async () => {
    const f = harness({ hub: false });
    const { botId } = await signIn(f.client);
    const view = await f.client.autopilot.get({ botId });
    expect(view.settings).toEqual({
      quietFrom: 1260,
      quietTo: 480,
      timeZone: "UTC",
      discloseAi: false,
      version: 0,
    });
    expect(view.rows.map((row) => [row.scope, row.state])).toEqual([
      ["x_posts", "off"],
      ["cms_publish", "off"],
    ]);
    expect(view.blocked).toEqual([]);

    const lined = await f.client.autopilot.set({ botId, version: 0, discloseAi: true });
    expect(lined.settings).toMatchObject({ discloseAi: true, version: 1 });
    expect(await refusal(f.client.autopilot.set({ botId, version: 0, quietFrom: 1320 }))).toEqual({
      code: "CONFLICT",
      seen: JSON.stringify({ message: autopilotErrors.CONFLICT.message, data: null }),
    });
    const quiet = await f.client.autopilot.set({
      botId,
      version: 1,
      quietFrom: 1320,
      quietTo: 420,
    });
    expect(quiet.settings).toMatchObject({
      quietFrom: 1320,
      quietTo: 420,
      discloseAi: true,
      version: 2,
    });
    // Nothing to change, or a minute past the day: refused on its shape.
    expect((await refusal(f.client.autopilot.set({ botId, version: 2 }))).code).toBe("BAD_REQUEST");
    expect((await refusal(f.client.autopilot.set({ botId, version: 2, quietTo: 1440 }))).code).toBe(
      "BAD_REQUEST",
    );

    f.clock.ms += MINUTE_MS;
    const paused = await f.client.autopilot.pause({ botId });
    expect(paused.settings.pausedAt).toBe(iso(f.clock.ms));
    // Pausing twice keeps the first time.
    f.clock.ms += MINUTE_MS;
    expect((await f.client.autopilot.pause({ botId })).settings.pausedAt).toBe(
      paused.settings.pausedAt,
    );
    const resumed = await f.client.autopilot.resume({ botId });
    expect(resumed.settings).not.toHaveProperty("pausedAt");
    expect(resumed.settings.version).toBeGreaterThan(paused.settings.version);
  });

  it("answers only the bot's owner, about the owner's own bot", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const stranger = f.another();
    await signIn(stranger);
    const calls = (client: AppClient, target: string) => [
      client.autopilot.get({ botId: target }),
      client.autopilot.set({ botId: target, version: 0, discloseAi: true }),
      client.autopilot.pause({ botId: target }),
      client.autopilot.resume({ botId: target }),
      client.autopilot.turnOff({ botId: target, scope: "x_posts" }),
      client.autopilot.allow({
        botId: target,
        mandates: [xMandate(`${randomUUID()}:account`)],
        consentVersion: CONSENT_VERSION,
      }),
    ];
    for (const call of [...calls(stranger, botId), ...calls(f.client, randomUUID())]) {
      expect((await refusal(call)).code).toBe("NOT_FOUND");
    }
    // The stranger changed nothing.
    expect((await f.client.autopilot.get({ botId })).settings.version).toBe(0);
    const signedOut = connect(f.app);
    expect((await refusal(signedOut.autopilot.get({ botId }))).code).toBe("UNAUTHORIZED");
  });

  it("renews by allowing again: the old mandate ends and its queue moves to the new one", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    if (!account) throw new Error("No account");
    await onboardCmo(f, botId, ["x"]);
    const allow = async (cap: number) =>
      xRow(
        await f.client.autopilot.allow({
          botId,
          mandates: [{ ...xMandate(account.id), cap }],
          consentVersion: CONSENT_VERSION,
        }),
      );
    const first = (await allow(2))?.mandate;
    if (!first) throw new Error("No mandate");
    const queued = await seedItem(f, botId, {
      body: SECOND,
      status: "scheduled",
      destinationId: account.id,
      grantId: first.id,
      scheduledFor: new Date(f.clock.ms + 3 * 60 * MINUTE_MS),
    });

    f.clock.ms += DAY_MS;
    const renewed = await allow(3);
    expect(renewed).toMatchObject({
      state: "on",
      mandate: { cap: 3, expiresAt: iso(f.clock.ms + 30 * DAY_MS), revokedAt: null },
    });
    expect(renewed?.mandate?.id).not.toBe(first.id);
    const stored = await f.repos.standingGrants.findById(botId, first.id);
    expect(stored?.revokedAt?.toISOString()).toBe(iso(f.clock.ms));
    const moved = (await readFeed(f.client, botId)).goingOut.find((item) => item.id === queued.id);
    expect(moved).toMatchObject({ status: "scheduled", grantId: renewed?.mandate?.id });
  });

  it("ends a mandate through grants.revoke as Turn off does, and never lists it", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    if (!account) throw new Error("No account");
    await onboardCmo(f, botId, ["x"]);
    const mandate = xRow(
      await f.client.autopilot.allow({
        botId,
        mandates: [xMandate(account.id)],
        consentVersion: CONSENT_VERSION,
      }),
    )?.mandate;
    if (!mandate) throw new Error("No mandate");
    const queued = await seedItem(f, botId, {
      body: SECOND,
      status: "scheduled",
      destinationId: account.id,
      grantId: mandate.id,
      scheduledFor: new Date(f.clock.ms + 3 * 60 * MINUTE_MS),
    });
    expect((await f.client.grants.list({ botId })).grants).toEqual([]);

    f.clock.ms += MINUTE_MS;
    const { grant } = await f.client.grants.revoke({ botId, id: mandate.id });
    expect(grant).toMatchObject({ id: mandate.id, scope: "x_posts", revokedAt: iso(f.clock.ms) });
    expect(xRow(await f.client.autopilot.get({ botId }))?.state).toBe("off");
    const back = (await readFeed(f.client, botId)).needsYou.find((item) => item.id === queued.id);
    expect(back).toMatchObject({ status: "proposed", grantId: mandate.id });
    expect(back).not.toHaveProperty("needs");
    expect((await f.client.grants.list({ botId })).grants).toEqual([]);
  });
});

describe("Going out moves", () => {
  it("stops, posts now and takes down only what can move that way, never echoing a body", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    if (!account) throw new Error("No account");
    await onboardCmo(f, botId, ["x"]);
    const mandate = xRow(
      await f.client.autopilot.allow({
        botId,
        mandates: [xMandate(account.id)],
        consentVersion: CONSENT_VERSION,
      }),
    )?.mandate;
    if (!mandate) throw new Error("No mandate");
    const queue = (body: string) =>
      seedItem(f, botId, {
        body,
        status: "scheduled",
        destinationId: account.id,
        grantId: mandate.id,
        scheduledFor: new Date(f.clock.ms + 3 * 60 * MINUTE_MS),
      });
    const toStop = await queue(THIRD);
    const toSend = await queue(FOURTH);
    const proposal = await seedItem(f, botId, { body: FIFTH, destinationId: account.id });
    const target = (item: { id: string; version: number }) => ({
      botId,
      id: item.id,
      version: item.version,
    });
    const quiet = (seen: string) => {
      for (const body of [THIRD, FOURTH, FIFTH]) expect(seen).not.toContain(body);
    };

    // A version the owner never saw, an unknown item, another bot's and a stranger's.
    for (const call of [
      f.client.items.stop({ ...target(toStop), version: 2 }),
      f.client.items.postNow({ ...target(toSend), version: 2 }),
    ]) {
      const refused = await refusal(call);
      expect(refused.code).toBe("CONFLICT");
      quiet(refused.seen);
    }
    expect((await refusal(f.client.items.stop({ ...target(toStop), id: randomUUID() }))).code).toBe(
      "NOT_FOUND",
    );
    // Each move names the bot: the owner's other bot reads the item as missing.
    const { bot: other } = await f.client.bots.create({ name: "Other" });
    for (const call of [
      f.client.items.stop({ ...target(toStop), botId: other.id }),
      f.client.items.postNow({ ...target(toSend), botId: other.id }),
      f.client.items.takeDown({ ...target(toSend), botId: other.id }),
    ]) {
      expect((await refusal(call)).code).toBe("NOT_FOUND");
    }
    const stranger = f.another();
    await signIn(stranger);
    for (const call of [
      stranger.items.stop(target(toStop)),
      stranger.items.postNow(target(toSend)),
      stranger.items.takeDown(target(toSend)),
    ]) {
      expect((await refusal(call)).code).toBe("NOT_FOUND");
    }
    // Only Going out stops or posts now, and only what shipped comes down.
    for (const call of [
      f.client.items.stop(target(proposal)),
      f.client.items.postNow(target(proposal)),
      f.client.items.takeDown(target(proposal)),
      f.client.items.takeDown(target(toSend)),
    ]) {
      const refused = await refusal(call);
      expect(refused).toEqual({ code: "BAD_REQUEST", seen: expect.stringContaining(CANNOT) });
      quiet(refused.seen);
    }
    expect(f.queue.size).toBe(0);

    f.clock.ms += MINUTE_MS;
    const { item: stopped } = await f.client.items.stop(target(toStop));
    expect(stopped).toMatchObject({
      status: "proposed",
      needs: "stopped",
      stoppedAt: iso(f.clock.ms),
      grantId: mandate.id,
      version: 2,
    });
    expect(stopped).not.toHaveProperty("scheduledFor");

    const { item: sending } = await f.client.items.postNow(target(toSend));
    expect(sending).toMatchObject({
      status: "authorized",
      approvedAt: iso(f.clock.ms),
      version: 2,
    });
    expect(sending).not.toHaveProperty("scheduledFor");
    expect(f.queue.size).toBe(1);
    await f.queue.drain();
    const sent = (await readFeed(f.client, botId)).shipped.find((item) => item.id === toSend.id);
    expect(sent).toMatchObject({ status: "published", approvedAt: iso(f.clock.ms) });
    if (!sent?.remoteId) throw new Error("No receipt");
    expect(f.social.inspect().posts.map((post) => post.text)).toEqual([FOURTH]);

    f.clock.ms += MINUTE_MS;
    // A version the owner never saw takes nothing down, and says nothing of the post.
    const stale = await refusal(f.client.items.takeDown({ ...target(sent), version: 9 }));
    expect(stale.code).toBe("CONFLICT");
    quiet(stale.seen);
    expect(f.deleted).toEqual([]);
    const { item: down } = await f.client.items.takeDown(target(sent));
    expect(down).toMatchObject({ status: "removed", takenDownAt: iso(f.clock.ms) });
    expect(f.deleted).toEqual([sent.remoteId]);
    // Once down, there is nothing to take down.
    const again = await refusal(f.client.items.takeDown(target(down)));
    expect(again).toEqual({ code: "BAD_REQUEST", seen: expect.stringContaining(CANNOT) });
    expect(f.deleted).toHaveLength(1);
  });

  it("takes a live article back to draft at the blog, and pauses nothing", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const blog = destinations.find((entry) => entry.kind === "cms");
    if (!blog) throw new Error("No blog");
    const at = new Date(f.clock.ms);
    const article = await seedItem(f, botId, {
      kind: "article",
      channel: "cms",
      title: "Fictional field guide",
      body: "# Fictional field guide\n\nWhere the night log lives.",
      status: "published",
      destinationId: blog.id,
      remoteId: "0123456789abcdef",
      url: "https://fake.invalid/fictional-field-guide",
      publishedAt: at,
      approvedAt: at,
    });
    f.clock.ms += MINUTE_MS;
    const { item } = await f.client.items.takeDown({
      botId,
      id: article.id,
      version: article.version,
    });
    expect(item).toMatchObject({ status: "removed", takenDownAt: iso(f.clock.ms) });
    expect(f.cms.inspect().unpublished).toEqual(["0123456789abcdef"]);
    expect(f.deleted).toEqual([]);
    const again = await refusal(
      f.client.items.takeDown({ botId, id: item.id, version: item.version }),
    );
    expect(again).toEqual({ code: "BAD_REQUEST", seen: expect.stringContaining(CANNOT) });
    expect(f.cms.inspect().unpublished).toHaveLength(1);
  });

  it("says why a take down failed by its code alone, and leaves the post up", async () => {
    const f = harness();
    const { botId } = await signIn(f.client);
    const { destinations } = await connectFake(f, botId);
    const account = destinations.find((entry) => entry.kind === "social");
    if (!account) throw new Error("No account");
    const at = new Date(f.clock.ms);
    const shipped = await seedItem(f, botId, {
      body: FIRST,
      status: "published",
      destinationId: account.id,
      remoteId: "4242424242",
      publishedAt: at,
      approvedAt: at,
    });
    const target = { botId, id: shipped.id, version: shipped.version };
    // Last, since a refused token also marks the connection for reconnecting.
    for (const [failure, reason] of [
      ["provider", "provider"],
      ["rate_limit", "provider"],
      ["auth", "auth"],
    ] as const) {
      f.social.failNext(failure);
      expect(await refusal(f.client.items.takeDown(target))).toEqual({
        code: "TAKE_DOWN_FAILED",
        seen: JSON.stringify({
          message: takeDownErrors.TAKE_DOWN_FAILED.message,
          data: { reason },
        }),
      });
    }
    expect(f.deleted).toEqual([]);
    expect((await f.client.items.list({ botId })).items[0]).toMatchObject({
      status: "published",
      version: 1,
    });
    expect((await f.client.items.list({ botId })).items[0]).not.toHaveProperty("takenDownAt");
  });
});
