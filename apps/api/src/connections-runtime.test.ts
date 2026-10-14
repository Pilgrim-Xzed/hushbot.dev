import { generateKeyPairSync, randomBytes } from "node:crypto";
import { canConnectInBrowser, connectableProviders, createMemoryRepos } from "@hush/core";
import { describe, expect, it } from "vitest";
import {
  connectionStateKey,
  resolveConnectionCredentials,
  resolveConnections,
  resolveVaultKey,
  VAULT_KEY_BYTES,
  vaultKeyId,
} from "./runtime.js";

const KEY = randomBytes(VAULT_KEY_BYTES);
// A throwaway RSA key: the GitHub client parses the PEM, so a fixture string would not do.
const PEM = generateKeyPairSync("rsa", { modulusLength: 1024 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();
const GITHUB = {
  HUSH_GITHUB_APP_ID: "12345",
  HUSH_GITHUB_CLIENT_ID: "fixture-client-id",
  HUSH_GITHUB_CLIENT_SECRET: "fixture-client-secret",
  HUSH_GITHUB_APP_SLUG: "hush-fixture",
  HUSH_GITHUB_PRIVATE_KEY: Buffer.from(PEM).toString("base64"),
  HUSH_GITHUB_WEBHOOK_SECRET: "fixture-webhook-secret",
};
const PUBLIC = { HUSH_PUBLIC_URL: "https://hush.example.test/" };

describe("resolveVaultKey", () => {
  it("is null when unset", () => {
    expect(resolveVaultKey({})).toBeNull();
    expect(resolveVaultKey({ HUSH_VAULT_KEY: "  " })).toBeNull();
  });

  it("reads 32 bytes as hex or base64", () => {
    expect(resolveVaultKey({ HUSH_VAULT_KEY: KEY.toString("hex") })).toEqual(KEY);
    expect(resolveVaultKey({ HUSH_VAULT_KEY: ` ${KEY.toString("hex").toUpperCase()} ` })).toEqual(
      KEY,
    );
    expect(resolveVaultKey({ HUSH_VAULT_KEY: KEY.toString("base64") })).toEqual(KEY);
  });

  it.each(["short", "a".repeat(63), "z".repeat(64), randomBytes(16).toString("base64")])(
    "refuses %s by naming the variable, never the value",
    (value) => {
      expect(() => resolveVaultKey({ HUSH_VAULT_KEY: value })).toThrow(
        /^HUSH_VAULT_KEY must be 32 bytes as 64 hex characters or base64/,
      );
      expect(() => resolveVaultKey({ HUSH_VAULT_KEY: value })).not.toThrow(value);
    },
  );
});

describe("resolveConnectionCredentials", () => {
  it("offers nothing in the first-run configuration", () => {
    expect(resolveConnectionCredentials({})).toEqual({
      oauth: {},
      github: null,
      fake: false,
      publicUrl: null,
      vaultKey: null,
      previousVaultKey: null,
      secrets: [],
    });
  });

  it("enables a provider per credential pair and marks the secrets", () => {
    const resolved = resolveConnectionCredentials({
      ...PUBLIC,
      HUSH_VAULT_KEY: KEY.toString("hex"),
      HUSH_GOOGLE_CLIENT_ID: "google-id",
      HUSH_GOOGLE_CLIENT_SECRET: "google-secret",
      HUSH_LINKEDIN_CLIENT_ID: " linkedin-id ",
      HUSH_LINKEDIN_CLIENT_SECRET: " linkedin-secret ",
    });
    expect(resolved.oauth).toEqual({
      google: { clientId: "google-id", clientSecret: "google-secret" },
      linkedin: { clientId: "linkedin-id", clientSecret: "linkedin-secret" },
    });
    expect(resolved.github).toBeNull();
    expect(resolved.publicUrl).toBe("https://hush.example.test");
    expect(resolved.vaultKey).toEqual(KEY);
    // Secrets only: the client ids are public and stay out of the redaction list.
    expect(resolved.secrets).toEqual([
      "google-secret",
      "linkedin-secret",
      KEY.toString("hex"),
      KEY.toString("base64"),
    ]);
  });

  it("requires both halves of a pair, naming the missing variable", () => {
    expect(() => resolveConnectionCredentials({ HUSH_X_CLIENT_ID: "x-id" })).toThrow(
      /^HUSH_X_CLIENT_ID requires HUSH_X_CLIENT_SECRET to be set$/,
    );
    expect(() => resolveConnectionCredentials({ HUSH_X_CLIENT_SECRET: "x-secret" })).toThrow(
      /^HUSH_X_CLIENT_SECRET requires HUSH_X_CLIENT_ID to be set$/,
    );
  });

  it("reads the GitHub App's six values, decoding the PEM", () => {
    const resolved = resolveConnectionCredentials({
      ...PUBLIC,
      ...GITHUB,
      HUSH_VAULT_KEY: KEY.toString("hex"),
    });
    expect(resolved.github).toEqual({
      appId: "12345",
      clientId: "fixture-client-id",
      clientSecret: "fixture-client-secret",
      slug: "hush-fixture",
      privateKey: PEM,
      webhookSecret: "fixture-webhook-secret",
    });
    expect(resolved.secrets).toContain(PEM);
    expect(resolved.secrets).toContain("fixture-webhook-secret");
    expect(resolved.secrets).toContain("fixture-client-secret");
    const { HUSH_GITHUB_CLIENT_SECRET: _, ...incomplete } = GITHUB;
    expect(() => resolveConnectionCredentials({ ...PUBLIC, ...incomplete })).toThrow(
      "HUSH_GITHUB_APP_ID requires HUSH_GITHUB_CLIENT_SECRET to be set",
    );
    expect(() => resolveConnectionCredentials({ ...PUBLIC, HUSH_GITHUB_APP_ID: "12345" })).toThrow(
      /^HUSH_GITHUB_APP_ID requires HUSH_GITHUB_APP_SLUG to be set$/,
    );
    expect(() =>
      resolveConnectionCredentials({
        ...PUBLIC,
        ...GITHUB,
        HUSH_GITHUB_PRIVATE_KEY: Buffer.from("not a key").toString("base64"),
      }),
    ).toThrow(/^HUSH_GITHUB_PRIVATE_KEY must be the app's PEM private key, base64-encoded$/);
  });

  it("requires the vault key and a public URL as soon as a real provider is configured", () => {
    const google = { HUSH_GOOGLE_CLIENT_ID: "google-id", HUSH_GOOGLE_CLIENT_SECRET: "s" };
    expect(() => resolveConnectionCredentials({ ...google, ...PUBLIC })).toThrow(
      /^HUSH_GOOGLE_CLIENT_ID requires HUSH_VAULT_KEY to be set$/,
    );
    expect(() =>
      resolveConnectionCredentials({ ...google, HUSH_VAULT_KEY: KEY.toString("hex") }),
    ).toThrow(/^HUSH_GOOGLE_CLIENT_ID requires HUSH_PUBLIC_URL to be set$/);
    expect(() =>
      resolveConnectionCredentials({ ...GITHUB, HUSH_VAULT_KEY: KEY.toString("hex") }),
    ).toThrow(/^HUSH_GITHUB_APP_ID requires HUSH_PUBLIC_URL to be set$/);
  });

  it.each([
    "http://hush.example.test",
    "https://user:pw@hush.example.test",
    "https://hush.example.test/?x=1",
    "https://hush.example.test/#frag",
    "not a url",
  ])("refuses HUSH_PUBLIC_URL %s without echoing it", (value) => {
    const env = {
      HUSH_PUBLIC_URL: value,
      HUSH_VAULT_KEY: KEY.toString("hex"),
      HUSH_GOOGLE_CLIENT_ID: "google-id",
      HUSH_GOOGLE_CLIENT_SECRET: "google-secret",
    };
    expect(() => resolveConnectionCredentials(env)).toThrow(/^HUSH_PUBLIC_URL must be/);
    expect(() => resolveConnectionCredentials(env)).not.toThrow(value);
  });

  it("keeps a loopback http public URL for local development", () => {
    expect(
      resolveConnectionCredentials({
        HUSH_PUBLIC_URL: "http://localhost:3102/",
        HUSH_VAULT_KEY: KEY.toString("hex"),
        HUSH_X_CLIENT_ID: "x-id",
        HUSH_X_CLIENT_SECRET: "x-secret",
      }).publicUrl,
    ).toBe("http://localhost:3102");
  });

  describe("rotation", () => {
    const previous = randomBytes(VAULT_KEY_BYTES);

    it("reads the retired key beside the active one and marks both secret", () => {
      const resolved = resolveConnectionCredentials({
        HUSH_VAULT_KEY: KEY.toString("hex"),
        HUSH_VAULT_KEY_PREVIOUS: previous.toString("base64"),
      });
      expect(resolved.vaultKey).toEqual(KEY);
      expect(resolved.previousVaultKey).toEqual(previous);
      expect(resolved.secrets).toContain(previous.toString("hex"));
      expect(resolved.secrets).toContain(previous.toString("base64"));
    });

    it("refuses a retired key alone, or one equal to the active key", () => {
      expect(() =>
        resolveConnectionCredentials({ HUSH_VAULT_KEY_PREVIOUS: previous.toString("hex") }),
      ).toThrow(/^HUSH_VAULT_KEY_PREVIOUS requires HUSH_VAULT_KEY to be set$/);
      expect(() =>
        resolveConnectionCredentials({
          HUSH_VAULT_KEY: KEY.toString("hex"),
          HUSH_VAULT_KEY_PREVIOUS: KEY.toString("base64"),
        }),
      ).toThrow(/^HUSH_VAULT_KEY_PREVIOUS must differ from HUSH_VAULT_KEY$/);
      expect(() =>
        resolveConnectionCredentials({
          HUSH_VAULT_KEY: KEY.toString("hex"),
          HUSH_VAULT_KEY_PREVIOUS: "short",
        }),
      ).toThrow(/^HUSH_VAULT_KEY_PREVIOUS must be 32 bytes/);
    });
  });

  describe("the fake provider", () => {
    it("needs only the vault key, and calls back on this API", () => {
      const resolved = resolveConnectionCredentials({
        HUSH_CONNECTIONS_FAKE: "1",
        HUSH_VAULT_KEY: KEY.toString("hex"),
      });
      expect(resolved.fake).toBe(true);
      expect(resolved.publicUrl).toBe("http://127.0.0.1:3102");
      expect(
        resolveConnectionCredentials({
          HUSH_CONNECTIONS_FAKE: "1",
          HUSH_VAULT_KEY: KEY.toString("hex"),
          API_PORT: "3202",
        }).publicUrl,
      ).toBe("http://127.0.0.1:3202");
      expect(
        resolveConnectionCredentials({
          HUSH_CONNECTIONS_FAKE: "1",
          HUSH_VAULT_KEY: KEY.toString("hex"),
          API_URL: "http://localhost:3102/",
        }).publicUrl,
      ).toBe("http://localhost:3102");
      expect(
        resolveConnectionCredentials({
          HUSH_CONNECTIONS_FAKE: "1",
          HUSH_VAULT_KEY: KEY.toString("hex"),
          ...PUBLIC,
        }).publicUrl,
      ).toBe("https://hush.example.test");
    });

    it("still requires the vault key", () => {
      expect(() => resolveConnectionCredentials({ HUSH_CONNECTIONS_FAKE: "1" })).toThrow(
        /^HUSH_CONNECTIONS_FAKE=1 requires HUSH_VAULT_KEY to be set$/,
      );
    });

    it("is ignored in production and for any value but 1", () => {
      expect(
        resolveConnectionCredentials({ HUSH_CONNECTIONS_FAKE: "1", NODE_ENV: "production" }),
      ).toMatchObject({ fake: false, publicUrl: null });
      expect(resolveConnectionCredentials({ HUSH_CONNECTIONS_FAKE: "true" })).toMatchObject({
        fake: false,
      });
    });
  });
});

describe("resolveConnections", () => {
  const deps = () => ({ repos: createMemoryRepos(), now: () => new Date(0) });

  it("offers no hub without a vault key", () => {
    expect(resolveConnections(resolveConnectionCredentials({}), deps())).toEqual({ hub: null });
  });

  it("wires the token providers and the vitals audit on the vault key alone", () => {
    const { hub } = resolveConnections(
      resolveConnectionCredentials({
        HUSH_VAULT_KEY: KEY.toString("hex"),
        HUSH_PUBLIC_URL: "https://hush.example.test",
      }),
      deps(),
    );
    if (!hub) throw new Error("No hub");
    expect(connectableProviders(hub.providers)).toEqual(["wordpress", "webflow", "ghost"]);
    expect(hub.providers.audit).toBeDefined();
    // WordPress alone also connects in the browser: the desktop's hush:// flow.
    expect(Object.keys(hub.providers.oauth)).toEqual(["wordpress"]);
    expect(canConnectInBrowser(hub.providers, "wordpress")).toBe(true);
    expect(hub.providers.social).toEqual({});
    expect(Buffer.from(hub.stateKey as Uint8Array)).toHaveLength(32);
  });

  it("adds one OAuth client and its adapter per credential pair, and the whole fake provider", () => {
    const { hub } = resolveConnections(
      resolveConnectionCredentials({
        ...PUBLIC,
        ...GITHUB,
        HUSH_VAULT_KEY: KEY.toString("hex"),
        HUSH_GOOGLE_CLIENT_ID: "google-id",
        HUSH_GOOGLE_CLIENT_SECRET: "google-secret",
        HUSH_X_CLIENT_ID: "x-id",
        HUSH_X_CLIENT_SECRET: "x-secret",
        HUSH_LINKEDIN_CLIENT_ID: "linkedin-id",
        HUSH_LINKEDIN_CLIENT_SECRET: "linkedin-secret",
        HUSH_WORDPRESS_COM_CLIENT_ID: "wpcom-id",
        HUSH_WORDPRESS_COM_CLIENT_SECRET: "wpcom-secret",
        HUSH_CONNECTIONS_FAKE: "1",
      }),
      deps(),
    );
    if (!hub) throw new Error("No hub");
    expect(connectableProviders(hub.providers)).toEqual([
      "google",
      "x",
      "linkedin",
      "github",
      "wordpress",
      "wordpress_com",
      "webflow",
      "ghost",
      "fake",
    ]);
    // Each client sends the owner to its provider with the registered callback.
    const authorize = (provider: "google" | "x" | "linkedin" | "wordpress_com" | "github") =>
      hub.providers.oauth[provider]?.authorizeUrl("1.0.state.mac", "challenge") ?? "";
    expect(authorize("google")).toContain(
      encodeURIComponent("https://hush.example.test/connections/callback/google"),
    );
    expect(authorize("x")).toContain(
      encodeURIComponent("https://hush.example.test/connections/callback/x"),
    );
    expect(authorize("linkedin")).toContain(
      encodeURIComponent("https://hush.example.test/connections/callback/linkedin"),
    );
    expect(authorize("wordpress_com")).toContain(
      encodeURIComponent("https://hush.example.test/connections/callback/wordpress_com"),
    );
    expect(authorize("github")).toContain("github.com/apps/hush-fixture/installations/new");
    // The fake calls this API back and brings its own adapters.
    expect(authorize("github")).not.toContain("hush.example.test/connections/callback/github?");
    expect(hub.providers.oauth.fake?.authorizeUrl("1.0.state.mac", "challenge")).toBe(
      "https://hush.example.test/connections/callback/fake?code=fake-ok&state=1.0.state.mac",
    );
    expect(hub.providers.social.fake?.provider).toBe("fake");
    expect(hub.providers.cms.fake?.provider).toBe("fake");
    expect(hub.providers.repo.fake?.provider).toBe("fake");
    expect(hub.providers.analytics.fake?.provider).toBe("fake");
    expect(hub.providers.analytics.google?.provider).toBe("google");
  });

  it("names keys by a hash and derives the state key, both stable across restarts", () => {
    expect(vaultKeyId(KEY)).toMatch(/^[0-9a-f]{16}$/);
    expect(vaultKeyId(KEY)).toBe(vaultKeyId(Buffer.from(KEY)));
    expect(vaultKeyId(KEY)).not.toBe(vaultKeyId(randomBytes(VAULT_KEY_BYTES)));
    expect(connectionStateKey(KEY)).toEqual(connectionStateKey(Buffer.from(KEY)));
    expect(connectionStateKey(KEY)).not.toEqual(KEY);
    expect(connectionStateKey(KEY)).not.toEqual(connectionStateKey(randomBytes(VAULT_KEY_BYTES)));
  });
});
