import { describe, expect, it } from "vitest";
import type * as z from "zod";
import { AUTOPILOT_SCOPES, scopeForItem } from "./autopilot.js";
import { SystemStatusSchema } from "./chat.js";
import type { Connection, Destination, StandingGrant } from "./connections.js";
import {
  AUTHORIZE_URL_MAX_LENGTH,
  AuthorizeUrlSchema,
  BeginConnectionInput,
  CARD_GRANT_SCOPES,
  CONNECTION_FLOWS,
  CONNECTION_KINDS,
  CONNECTION_PROVIDER_KINDS,
  CONNECTION_PROVIDER_TARGETS,
  CONNECTION_PROVIDERS,
  CONNECTION_SCOPE_MAX_LENGTH,
  CONNECTION_SCOPES_MAX,
  CONNECTION_SECRET_MAX_LENGTH,
  CONNECTION_STATE_MAX_LENGTH,
  CONNECTION_STATUSES,
  CONNECTION_TARGETS,
  CONNECTIONS_CALLBACK_PATH,
  CONNECTIONS_WORDPRESS_PATH,
  ConnectionSchema,
  ConnectTokenInput,
  ConnectWordPressInput,
  connectionErrors,
  connectionFlows,
  connectionKind,
  connectionProviderLabel,
  connectionTargetLabel,
  DESTINATION_FIELDS_MAX,
  DESTINATION_KINDS,
  DestinationSchema,
  destinationAcceptsChannel,
  destinationId,
  destinationKindForChannel,
  isCardGrantScope,
  parseDestinationId,
  STANDING_GRANT_CAP_MAX,
  STANDING_GRANT_CHANNELS,
  STANDING_GRANT_DAYS_MAX,
  STANDING_GRANT_SCOPES,
  StandingGrantRequestSchema,
  StandingGrantSchema,
} from "./connections.js";
import {
  DELIVERY_FAILURES,
  DESTINATION_ID_MAX_LENGTH,
  MARKETING_ITEM_CHANNELS,
} from "./marketing-items.js";
import { appContract } from "./rpc.js";

function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}
function errorsOf(procedure: unknown) {
  return (procedure as { "~orpc": { errorMap: Record<string, unknown> } })["~orpc"].errorMap;
}
const issuePaths = (result: z.ZodSafeParseResult<unknown>) =>
  result.success ? [] : result.error.issues.map((issue) => issue.path);

const AT = "2026-10-11T07:00:00.000Z";
const connection: Connection = {
  id: "conn-1",
  botId: "bot-1",
  provider: "fake",
  kind: "oauth",
  status: "connected",
  scopes: ["tweet.write"],
  createdAt: AT,
  lastVerifiedAt: AT,
  revokedAt: null,
};
const destination: Destination = {
  id: "conn-1:blog",
  connectionId: "conn-1",
  provider: "fake",
  kind: "cms",
  name: "Fake blog",
  fields: [{ id: "title", type: "PlainText" }],
};
const grant: StandingGrant = {
  id: "grant-1",
  botId: "bot-1",
  scope: "cms_drafts",
  destinationId: "conn-1:blog",
  cap: 5,
  expiresAt: "2026-11-10T07:00:00.000Z",
  createdAt: AT,
  revokedAt: null,
  usedToday: 1,
};

describe("connection vocabulary", () => {
  it("lists providers, kinds, statuses, destination kinds and grant scopes in spec order", () => {
    expect(CONNECTION_PROVIDERS).toEqual([
      "google",
      "x",
      "linkedin",
      "github",
      "wordpress",
      "wordpress_com",
      "webflow",
      "ghost",
      "shopify",
      "notion",
      "framer",
      "wix",
      "sanity",
      "fake",
    ]);
    expect(CONNECTION_KINDS).toEqual(["oauth", "token", "app_install"]);
    expect(CONNECTION_STATUSES).toEqual(["pending", "connected", "expired", "revoked"]);
    expect(DESTINATION_KINDS).toEqual(["social", "cms", "repo", "analytics"]);
    expect(CARD_GRANT_SCOPES).toEqual(["cms_drafts", "repo_prs"]);
    expect(STANDING_GRANT_SCOPES).toEqual(["cms_drafts", "repo_prs", "x_posts", "cms_publish"]);
    expect(CONNECTION_FLOWS).toEqual(["browser", "token"]);
    expect(CONNECTION_TARGETS).toEqual(["site_url", "shop_domain", "site_id", "project_id"]);
    expect([STANDING_GRANT_DAYS_MAX, STANDING_GRANT_CAP_MAX, DESTINATION_ID_MAX_LENGTH]).toEqual([
      30, 50, 120,
    ]);
    expect(CONNECTIONS_CALLBACK_PATH).toBe("/connections/callback");
    expect(CONNECTIONS_WORDPRESS_PATH).toBe("/connections/wordpress");
  });

  it("gives every provider a kind, a flow and a label", () => {
    expect(Object.keys(CONNECTION_PROVIDER_KINDS)).toEqual([...CONNECTION_PROVIDERS]);
    expect(CONNECTION_PROVIDER_KINDS).toEqual({
      google: "oauth",
      x: "oauth",
      linkedin: "oauth",
      github: "app_install",
      wordpress: "token",
      wordpress_com: "oauth",
      webflow: "token",
      ghost: "token",
      shopify: "token",
      notion: "token",
      framer: "token",
      wix: "token",
      sanity: "token",
      fake: "oauth",
    });
    const labels = CONNECTION_PROVIDERS.map(connectionProviderLabel);
    expect(new Set(labels).size).toBe(CONNECTION_PROVIDERS.length);
    expect(labels.every((label) => label.length > 0)).toBe(true);
    expect(connectionProviderLabel("wordpress_com")).toBe("WordPress.com");
    expect(connectionProviderLabel("linkedin")).toBe("LinkedIn");
    for (const provider of CONNECTION_PROVIDERS) {
      const flows = connectionFlows(provider);
      expect(flows.length).toBeGreaterThan(0);
      if (provider === "wordpress") expect(flows).toEqual(["browser", "token"]);
      else if (connectionKind(provider) === "token") expect(flows).toEqual(["token"]);
      else expect(flows).toEqual(["browser"]);
    }
  });

  it("names what each token provider needs beside its key", () => {
    expect(CONNECTION_PROVIDER_TARGETS).toEqual({
      wordpress: "site_url",
      ghost: "site_url",
      shopify: "shop_domain",
      wix: "site_id",
      sanity: "project_id",
      framer: "project_id",
    });
    expect(CONNECTION_TARGETS.map(connectionTargetLabel)).toEqual([
      "Site URL",
      "Shop domain",
      "Site id",
      "Project id",
    ]);
  });
});

describe("ConnectionSchema", () => {
  it("parses a wire connection and strips identity, label and credential fields", () => {
    expect(
      ConnectionSchema.parse({
        ...connection,
        userId: "owner",
        label: "@someone",
        handle: "someone",
        email: "a@b.test",
        accessToken: "secret",
        secretId: "sec-1",
      }),
    ).toEqual(connection);
    const full = {
      ...connection,
      provider: "linkedin" as const,
      status: "expired" as const,
      expiresAt: "2026-12-10T07:00:00.000Z",
      lastVerifiedAt: null,
      revokedAt: AT,
    };
    expect(ConnectionSchema.parse(full)).toEqual(full);
  });

  it("bounds scopes and refuses unknown providers, kinds and statuses", () => {
    expect(
      ConnectionSchema.safeParse({
        ...connection,
        scopes: Array.from({ length: CONNECTION_SCOPES_MAX }, (_, i) => `scope.${i}`),
      }).success,
    ).toBe(true);
    for (const bad of [
      { scopes: Array.from({ length: CONNECTION_SCOPES_MAX + 1 }, (_, i) => `scope.${i}`) },
      { scopes: ["x".repeat(CONNECTION_SCOPE_MAX_LENGTH + 1)] },
      { scopes: [""] },
      { provider: "twitter" },
      { kind: "password" },
      { status: "live" },
      { expiresAt: "tomorrow" },
      { lastVerifiedAt: undefined },
      { revokedAt: undefined },
    ]) {
      expect(ConnectionSchema.safeParse({ ...connection, ...bad }).success).toBe(false);
    }
  });
});

describe("destinations", () => {
  it("joins and splits an opaque id on the first colon only", () => {
    expect(destinationId("conn-1", "blog")).toBe("conn-1:blog");
    expect(parseDestinationId("conn-1:blog")).toEqual({ connectionId: "conn-1", targetId: "blog" });
    const site = destinationId("conn-2", "sc-domain:example.test");
    expect(parseDestinationId(site)).toEqual({
      connectionId: "conn-2",
      targetId: "sc-domain:example.test",
    });
    for (const bad of [
      "",
      ":",
      "a:",
      ":b",
      "noseparator",
      `${"c".repeat(100)}:${"t".repeat(21)}`,
    ]) {
      expect(parseDestinationId(bad)).toBeNull();
    }
    expect(() => destinationId("conn:1", "blog")).toThrow("Invalid destination");
    expect(() => destinationId("", "blog")).toThrow("Invalid destination");
    expect(() => destinationId("conn-1", "")).toThrow("Invalid destination");
    expect(() => destinationId("c".repeat(100), "t".repeat(21))).toThrow("Invalid destination");
  });

  it("parses a destination whose id names its connection, with bounded fields", () => {
    expect(DestinationSchema.parse({ ...destination, owner: "someone" })).toEqual(destination);
    const { fields: _fields, ...bare } = destination;
    expect(DestinationSchema.parse(bare)).toEqual(bare);
    expect(DestinationSchema.parse({ ...destination, name: "  Fake blog  " }).name).toBe(
      "Fake blog",
    );
    const mismatched = DestinationSchema.safeParse({ ...destination, connectionId: "conn-9" });
    expect(issuePaths(mismatched)).toEqual([["id"]]);
    expect(
      DestinationSchema.safeParse({
        ...destination,
        fields: Array.from({ length: DESTINATION_FIELDS_MAX }, (_, i) => ({
          id: `f${i}`,
          type: "text",
        })),
      }).success,
    ).toBe(true);
    for (const bad of [
      {
        fields: Array.from({ length: DESTINATION_FIELDS_MAX + 1 }, () => ({ id: "f", type: "t" })),
      },
      { fields: [{ id: "", type: "t" }] },
      { id: "x".repeat(DESTINATION_ID_MAX_LENGTH + 1) },
      { id: "blog" },
      { kind: "mail" },
      { provider: "medium" },
      { name: "" },
      { name: "x".repeat(121) },
    ]) {
      expect(DestinationSchema.safeParse({ ...destination, ...bad }).success).toBe(false);
    }
  });

  it("maps a channel to the destination kind that carries it", () => {
    expect(MARKETING_ITEM_CHANNELS.map(destinationKindForChannel)).toEqual([
      "social",
      "social",
      null,
      null,
      null,
      "cms",
      "repo",
      null,
      null,
    ]);
  });

  it("sends social posts only to their own network, cms and repo items to any of their kind", () => {
    const x = { provider: "x", kind: "social" } as const;
    const linkedin = { provider: "linkedin", kind: "social" } as const;
    const fake = { provider: "fake", kind: "social" } as const;
    const blog = { provider: "wordpress", kind: "cms" } as const;
    const repo = { provider: "github", kind: "repo" } as const;
    const property = { provider: "google", kind: "analytics" } as const;
    expect(destinationAcceptsChannel(x, "x")).toBe(true);
    expect(destinationAcceptsChannel(x, "linkedin")).toBe(false);
    expect(destinationAcceptsChannel(linkedin, "linkedin")).toBe(true);
    expect(destinationAcceptsChannel(linkedin, "x")).toBe(false);
    expect(destinationAcceptsChannel(fake, "x")).toBe(true);
    expect(destinationAcceptsChannel(fake, "linkedin")).toBe(true);
    expect(destinationAcceptsChannel(fake, "cms")).toBe(false);
    expect(destinationAcceptsChannel(blog, "cms")).toBe(true);
    expect(destinationAcceptsChannel({ provider: "fake", kind: "cms" }, "cms")).toBe(true);
    expect(destinationAcceptsChannel(blog, "site")).toBe(false);
    expect(destinationAcceptsChannel(repo, "repo")).toBe(true);
    expect(destinationAcceptsChannel(repo, "cms")).toBe(false);
    for (const channel of MARKETING_ITEM_CHANNELS) {
      expect(destinationAcceptsChannel(property, channel)).toBe(false);
    }
    for (const channel of ["reddit", "hacker_news", "video", "mail"] as const) {
      expect(destinationAcceptsChannel(x, channel)).toBe(false);
    }
  });
});

describe("standing grants", () => {
  it("covers one channel per scope: X only by autopilot, and never LinkedIn, Reddit or HN", () => {
    expect(STANDING_GRANT_CHANNELS).toEqual({
      cms_drafts: "cms",
      repo_prs: "repo",
      x_posts: "x",
      cms_publish: "cms",
    });
    for (const scope of CARD_GRANT_SCOPES) {
      expect(destinationKindForChannel(STANDING_GRANT_CHANNELS[scope])).not.toBe("social");
      expect(isCardGrantScope(scope)).toBe(true);
    }
    for (const scope of AUTOPILOT_SCOPES) expect(isCardGrantScope(scope)).toBe(false);
    const covered = new Set(Object.values(STANDING_GRANT_CHANNELS));
    for (const channel of ["linkedin", "reddit", "hacker_news", "mail", "video", "site"] as const) {
      expect(covered.has(channel), channel).toBe(false);
    }
    // Replies, comments and outreach have no scope, on any channel.
    for (const kind of ["reply", "comment", "outreach"]) {
      for (const channel of MARKETING_ITEM_CHANNELS) {
        expect(scopeForItem({ channel, kind }), `${channel} ${kind}`).toBeNull();
      }
    }
  });

  it("keeps card requests to the card scopes, as message blocks store them", () => {
    const request = { scope: "cms_drafts", destinationId: "conn-1:blog", days: 30, cap: 5 };
    expect(StandingGrantRequestSchema.parse({ ...request, scope: "repo_prs" }).scope).toBe(
      "repo_prs",
    );
    for (const scope of AUTOPILOT_SCOPES) {
      expect(StandingGrantRequestSchema.safeParse({ ...request, scope }).success).toBe(false);
    }
  });

  it("parses a mandate with its autopilot fields, and old grant rows as before", () => {
    const mandate: StandingGrant = {
      ...grant,
      scope: "x_posts",
      destinationId: "conn-1:x",
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      pausedAt: AT,
      pauseReason: "rate_limit",
      consentVersion: 1,
    };
    expect(StandingGrantSchema.parse(mandate)).toEqual(mandate);
    expect(StandingGrantSchema.parse({ ...mandate, scope: "cms_publish" }).scope).toBe(
      "cms_publish",
    );
    expect(StandingGrantSchema.parse(grant)).toEqual(grant);
    // Storage bounds only: policy limits are not on the wire.
    expect(
      StandingGrantSchema.safeParse({ ...mandate, cap: 9, holdMinutes: 2000, minGapMinutes: 0 })
        .success,
    ).toBe(true);
    expect(StandingGrantSchema.safeParse({ ...grant, holdMinutes: 60 }).success).toBe(true);
    for (const bad of [
      { holdMinutes: -1 },
      { holdMinutes: 10_081 },
      { minGapMinutes: 1.5 },
      { feeCapMillicents: -1 },
      { pausedAt: "yesterday" },
      { pauseReason: "tired" },
      { consentVersion: 0 },
    ]) {
      expect(
        StandingGrantSchema.safeParse({ ...mandate, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it("parses a wire grant, strips userId and keeps usedToday optional", () => {
    expect(StandingGrantSchema.parse({ ...grant, userId: "owner" })).toEqual(grant);
    const { usedToday: _used, ...bare } = grant;
    expect(StandingGrantSchema.parse(bare)).toEqual(bare);
    expect(StandingGrantSchema.parse({ ...grant, revokedAt: AT }).revokedAt).toBe(AT);
  });

  it("lasts at most 30 days from creation and caps items per day", () => {
    const created = Date.parse(grant.createdAt);
    const day = 86_400_000;
    const at = (ms: number) => new Date(ms).toISOString();
    expect(
      StandingGrantSchema.safeParse({ ...grant, expiresAt: at(created + 30 * day) }).success,
    ).toBe(true);
    expect(StandingGrantSchema.safeParse({ ...grant, expiresAt: at(created + day) }).success).toBe(
      true,
    );
    for (const expiresAt of [
      at(created + 30 * day + 1),
      at(created + 31 * day),
      grant.createdAt,
      at(created - day),
    ]) {
      expect(issuePaths(StandingGrantSchema.safeParse({ ...grant, expiresAt }))).toEqual([
        ["expiresAt"],
      ]);
    }
    expect(StandingGrantSchema.safeParse({ ...grant, cap: STANDING_GRANT_CAP_MAX }).success).toBe(
      true,
    );
    for (const bad of [
      { cap: 0 },
      { cap: STANDING_GRANT_CAP_MAX + 1 },
      { cap: 2.5 },
      { scope: "social_posts" },
      { destinationId: "x".repeat(DESTINATION_ID_MAX_LENGTH + 1) },
      { usedToday: -1 },
      { revokedAt: undefined },
    ]) {
      expect(StandingGrantSchema.safeParse({ ...grant, ...bad }).success).toBe(false);
    }
  });

  it("bounds what an owner may grant from a card", () => {
    const request = { scope: "cms_drafts", destinationId: "conn-1:blog", days: 30, cap: 5 };
    expect(StandingGrantRequestSchema.parse({ ...request, extra: true })).toEqual(request);
    for (const bad of [
      { days: 0 },
      { days: STANDING_GRANT_DAYS_MAX + 1 },
      { days: 1.5 },
      { cap: 0 },
      { cap: STANDING_GRANT_CAP_MAX + 1 },
      { scope: "repo_merges" },
      { destinationId: "" },
    ]) {
      expect(StandingGrantRequestSchema.safeParse({ ...request, ...bad }).success).toBe(false);
    }
  });
});

describe("connection inputs", () => {
  const site = "https://blog.example.test";

  it("begins a browser flow only for providers that have one", () => {
    expect(BeginConnectionInput.parse({ botId: "b1", provider: "google" })).toEqual({
      botId: "b1",
      provider: "google",
    });
    expect(BeginConnectionInput.safeParse({ botId: "b1", provider: "github" }).success).toBe(true);
    expect(BeginConnectionInput.safeParse({ botId: "b1", provider: "fake" }).success).toBe(true);
    expect(
      BeginConnectionInput.safeParse({ botId: "b1", provider: "wordpress", target: site }).success,
    ).toBe(true);
    expect(
      issuePaths(BeginConnectionInput.safeParse({ botId: "b1", provider: "wordpress" })),
    ).toEqual([["target"]]);
    expect(
      issuePaths(
        BeginConnectionInput.safeParse({
          botId: "b1",
          provider: "wordpress",
          target: "http://blog.example.test",
        }),
      ),
    ).toEqual([["target"]]);
    for (const provider of ["ghost", "notion", "shopify", "webflow"] as const) {
      const result = BeginConnectionInput.safeParse({ botId: "b1", provider, target: site });
      expect(issuePaths(result)[0]).toEqual(["provider"]);
    }
  });

  it("takes a pasted key only for token providers, with the target each one needs", () => {
    const base = { botId: "b1", provider: "notion", secret: "  ntn_secret  " };
    expect(ConnectTokenInput.parse(base)).toEqual({ ...base, secret: "ntn_secret" });
    expect(
      ConnectTokenInput.safeParse({ ...base, secret: "x".repeat(CONNECTION_SECRET_MAX_LENGTH) })
        .success,
    ).toBe(true);
    for (const secret of ["", " ", "x".repeat(CONNECTION_SECRET_MAX_LENGTH + 1)]) {
      expect(ConnectTokenInput.safeParse({ ...base, secret }).success).toBe(false);
    }
    for (const provider of [
      "google",
      "x",
      "linkedin",
      "github",
      "wordpress_com",
      "fake",
    ] as const) {
      expect(issuePaths(ConnectTokenInput.safeParse({ ...base, provider }))).toEqual([
        ["provider"],
      ]);
    }
    const wordpress = { ...base, provider: "wordpress", secret: "author:abcd efgh ijkl" };
    expect(ConnectTokenInput.safeParse({ ...wordpress, target: site }).success).toBe(true);
    expect(issuePaths(ConnectTokenInput.safeParse(wordpress))).toEqual([["target"]]);
    expect(
      issuePaths(ConnectTokenInput.safeParse({ ...wordpress, target: "blog.example.test" })),
    ).toEqual([["target"]]);
    const ghost = { ...base, provider: "ghost" };
    expect(ConnectTokenInput.safeParse({ ...ghost, target: site }).success).toBe(true);
    expect(issuePaths(ConnectTokenInput.safeParse(ghost))).toEqual([["target"]]);
    const shopify = { ...base, provider: "shopify" };
    expect(
      ConnectTokenInput.safeParse({ ...shopify, target: "my-shop.myshopify.com" }).success,
    ).toBe(true);
    for (const target of [undefined, "https://my-shop.myshopify.com", "my shop", "shop"]) {
      expect(issuePaths(ConnectTokenInput.safeParse({ ...shopify, target }))).toEqual([["target"]]);
    }
    for (const provider of ["sanity", "framer", "wix"] as const) {
      expect(ConnectTokenInput.safeParse({ ...base, provider, target: "abc123" }).success).toBe(
        true,
      );
      expect(issuePaths(ConnectTokenInput.safeParse({ ...base, provider }))).toEqual([["target"]]);
    }
    expect(ConnectTokenInput.safeParse({ ...base, provider: "webflow" }).success).toBe(true);
  });

  it("accepts a WordPress application password only for an https site, by state", () => {
    const body = { state: "signed-state", siteUrl: site, login: "author", password: "abcd efgh" };
    expect(ConnectWordPressInput.parse({ ...body, extra: "x" })).toEqual(body);
    expect(ConnectWordPressInput.parse({ ...body, password: " abcd efgh " }).password).toBe(
      "abcd efgh",
    );
    for (const bad of [
      { siteUrl: "http://blog.example.test" },
      { siteUrl: "javascript:alert(1)" },
      { siteUrl: "" },
      { state: "" },
      { state: "s".repeat(CONNECTION_STATE_MAX_LENGTH + 1) },
      { login: " " },
      { password: "" },
      { password: "p".repeat(201) },
    ]) {
      expect(ConnectWordPressInput.safeParse({ ...body, ...bad }).success).toBe(false);
    }
  });

  it("opens only http(s) authorize URLs", () => {
    expect(
      AuthorizeUrlSchema.safeParse("https://accounts.example.test/o/oauth2/auth").success,
    ).toBe(true);
    expect(
      AuthorizeUrlSchema.safeParse("http://127.0.0.1:3000/connections/callback/fake?code=fake-ok")
        .success,
    ).toBe(true);
    for (const bad of [
      "javascript:alert(1)",
      "ftp://example.test/",
      "hush://connections/wordpress",
      "not a url",
      `https://example.test/${"a".repeat(AUTHORIZE_URL_MAX_LENGTH)}`,
    ]) {
      expect(AuthorizeUrlSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("connection procedures", () => {
  it("lists, begins, connects by token, checks, revokes and re-lists, owner-scoped", () => {
    const { connections } = appContract;
    expect(inputOf(connections.list).parse({ botId: "b1", extra: 1 })).toEqual({ botId: "b1" });
    expect(inputOf(connections.begin)).toBe(BeginConnectionInput);
    expect(inputOf(connections.connectToken)).toBe(ConnectTokenInput);
    for (const procedure of [connections.check, connections.revoke, connections.destinations]) {
      expect(inputOf(procedure).parse({ botId: "b1", id: "conn-1" })).toEqual({
        botId: "b1",
        id: "conn-1",
      });
      expect(inputOf(procedure).safeParse({ botId: "b1" }).success).toBe(false);
    }
    const listed = { connections: [connection], destinations: [destination] };
    expect(outputOf(connections.list).parse(listed)).toEqual(listed);
    expect(outputOf(connections.connectToken).parse({ connection, destinations: [] })).toEqual({
      connection,
      destinations: [],
    });
    expect(outputOf(connections.destinations).parse({ destinations: [destination] })).toEqual({
      destinations: [destination],
    });
    expect(outputOf(connections.revoke).parse({ connection })).toEqual({ connection });
  });

  it("returns the authorize URL and the live label without ever storing either", () => {
    const begin = outputOf(appContract.connections.begin);
    expect(begin.safeParse({ authorizeUrl: "https://x.example.test/authorize" }).success).toBe(
      true,
    );
    expect(begin.safeParse({ authorizeUrl: "javascript:void(0)" }).success).toBe(false);
    const check = outputOf(appContract.connections.check);
    expect(check.parse({ connection, label: "Fake account" })).toEqual({
      connection,
      label: "Fake account",
    });
    expect(check.parse({ connection, label: null })).toEqual({ connection, label: null });
    for (const label of [undefined, "", "l".repeat(201)]) {
      expect(check.safeParse({ connection, label }).success).toBe(false);
    }
  });

  it("declares fixed errors whose only data is a failure code", () => {
    expect(Object.keys(connectionErrors)).toEqual([
      "NOT_FOUND",
      "PROVIDER_UNAVAILABLE",
      "CONNECTION_FAILED",
    ]);
    const reason = connectionErrors.CONNECTION_FAILED.data;
    for (const code of DELIVERY_FAILURES) expect(reason.parse({ reason: code }).reason).toBe(code);
    expect(reason.safeParse({ reason: "Invalid token: abc" }).success).toBe(false);
    const { connections } = appContract;
    for (const procedure of [
      connections.begin,
      connections.connectToken,
      connections.check,
      connections.revoke,
      connections.destinations,
    ]) {
      expect(errorsOf(procedure)).toEqual(connectionErrors);
    }
    expect(errorsOf(connections.list)).toEqual({});
  });

  it("lists and revokes grants by bot", () => {
    const { grants } = appContract;
    expect(inputOf(grants.list).parse({ botId: "b1" })).toEqual({ botId: "b1" });
    expect(inputOf(grants.revoke).parse({ botId: "b1", id: "grant-1" })).toEqual({
      botId: "b1",
      id: "grant-1",
    });
    expect(outputOf(grants.list).parse({ grants: [grant] })).toEqual({ grants: [grant] });
    expect(outputOf(grants.revoke).parse({ grant })).toEqual({ grant });
    expect(Object.keys(errorsOf(grants.revoke))).toEqual(["NOT_FOUND"]);
  });

  it("reports which providers the server can connect, empty from an older server", () => {
    const status = {
      modelConnected: true,
      model: "test/model",
      computers: { cloud: "none", host: "none", egress: false },
    };
    expect(SystemStatusSchema.parse(status).connections).toEqual({ providers: [] });
    expect(
      SystemStatusSchema.parse({ ...status, connections: { providers: ["google", "fake"] } })
        .connections,
    ).toEqual({ providers: ["google", "fake"] });
    expect(
      SystemStatusSchema.safeParse({ ...status, connections: { providers: ["medium"] } }).success,
    ).toBe(false);
    expect(SystemStatusSchema.safeParse({ ...status, connections: {} }).success).toBe(false);
  });
});
