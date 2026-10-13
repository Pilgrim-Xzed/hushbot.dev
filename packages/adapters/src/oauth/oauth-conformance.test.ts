import { createVerify, generateKeyPairSync } from "node:crypto";
import type { DeliveryFailure } from "@hush/contracts";
import type { OAuthClient } from "@hush/core";
import { codeChallenge, createCodeVerifier, DeliveryError } from "@hush/core";
import { describe, expect, it, vi } from "vitest";
import { createFakeOAuthClient, FAKE_CODE } from "./fake.js";
import { createGitHubAppClient, decodeGitHubPrivateKey } from "./github-app.js";
import { createGoogleOAuthClient, GOOGLE_SCOPES } from "./google.js";
import { createLinkedInOAuthClient, LINKEDIN_SCOPES, LINKEDIN_TOKEN_SECONDS } from "./linkedin.js";
import {
  createWordPressOAuthClient,
  WORDPRESS_APP_ID,
  WORDPRESS_SUCCESS_URL,
  wordPressSiteUrl,
} from "./wordpress.js";
import { createWordPressComOAuthClient, WORDPRESS_COM_SCOPES } from "./wordpress-com.js";
import { createXOAuthClient, X_SCOPES } from "./x.js";

const NOW = Date.parse("2026-10-11T12:00:00.000Z");
const clock = () => NOW;
const callback = (provider: string) => `https://hush.example.test/connections/callback/${provider}`;
const STATE = "signed.state.value~with-odd_chars";
const VERIFIER = createCodeVerifier();
const CHALLENGE = codeChallenge(VERIFIER);
const LEAK = "secret-leak-marker";
const failed = (reason: DeliveryFailure) => `Delivery failed: ${reason}`;

type Mode = "ok" | "unauthorized" | "rate_limited" | "down" | "offline" | "garbage" | "huge";
const FAILURES: Record<Exclude<Mode, "ok">, DeliveryFailure> = {
  unauthorized: "auth",
  rate_limited: "rate_limit",
  down: "provider",
  offline: "network",
  garbage: "provider",
  huge: "provider",
};

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
  init: RequestInit | undefined;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function failing(mode: Exclude<Mode, "ok">): Response {
  switch (mode) {
    case "unauthorized":
      return json({ error: "invalid_grant", error_description: LEAK }, 401);
    case "rate_limited":
      return json({ error: LEAK }, 429);
    case "down":
      return new Response(LEAK, { status: 503 });
    case "offline":
      throw new TypeError(`fetch failed ${LEAK}`);
    case "garbage":
      return new Response(`<html>${LEAK}</html>`, { status: 200 });
    case "huge":
      return new Response("x".repeat(1_100_000), { status: 200 });
  }
}

function stub(
  respond: (call: Call) => Response | null,
  isToken: (url: URL) => boolean,
  mode: Mode,
) {
  const calls: Call[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
      init,
    };
    calls.push(call);
    if (mode !== "ok" && isToken(call.url)) return failing(mode);
    const response = respond(call);
    return response ?? new Response(LEAK, { status: 500 });
  });
  return { fetcher, calls };
}

interface OAuthCase {
  name: string;
  make(fetcher: typeof fetch): OAuthClient;
  /** Canned provider answers; null when the provider never sees a call (fake). */
  respond: ((call: Call) => Response | null) | null;
  isToken: (url: URL) => boolean;
  tokenHost: string | null;
  code: string;
  /** Where the client authenticates itself on the token call. */
  clientAuth: "basic" | "bearer" | "body" | "none";
  challengeInUrl: boolean;
  redirectInUrl: boolean;
  /** Where the code travels on the exchange. */
  codeIn: "body" | "path";
  refresh: "rotates" | "keeps" | "mints" | "none";
  revokes: boolean;
  expires: boolean;
  /** Values that must never appear in an authorize URL, a query string or an error. */
  forbidden: string[];
}

const form = (call: Call) => new URLSearchParams(call.body);

function oauthConformance(c: OAuthCase) {
  describe(`${c.name} OAuth client`, () => {
    const client = (mode: Mode = "ok") => {
      const { fetcher, calls } = stub(c.respond ?? (() => null), c.isToken, mode);
      return { client: c.make(fetcher), calls };
    };
    const expectNoLeak = (value: string) => {
      for (const secret of c.forbidden) expect(value).not.toContain(secret);
    };
    const expectFailure = async (work: Promise<unknown>, reason: DeliveryFailure) => {
      const failure = await work.then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(DeliveryError);
      const error = failure as DeliveryError;
      expect(error.reason).toBe(reason);
      expect(error.message).toBe(`Delivery failed: ${reason}`);
      expectNoLeak(String(error));
      expectNoLeak(error.stack ?? "");
    };

    it("builds an http(s) authorize URL that carries the state and never a secret", () => {
      const url = new URL(client().client.authorizeUrl(STATE, CHALLENGE));
      expect(["https:", "http:"]).toContain(url.protocol);
      expect(url.searchParams.get("state")).toBe(STATE);
      expectNoLeak(url.toString());
      if (c.challengeInUrl) {
        expect(url.searchParams.get("code_challenge")).toBe(CHALLENGE);
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      } else {
        expect(url.searchParams.has("code_challenge")).toBe(false);
      }
      if (c.redirectInUrl) {
        expect(url.searchParams.get("redirect_uri")).toBe(callback(c.make(fetch).provider));
        expect(url.searchParams.get("response_type")).toBe("code");
      }
      expect(client().client.authorizeUrl(STATE, CHALLENGE)).toBe(url.toString());
      // Only WordPress needs a target; the others leave it out of the URL.
      expect(client().client.authorizeUrl(STATE, CHALLENGE, "https://site.example.test")).toBe(
        url.toString(),
      );
    });

    it("exchanges a code with one guarded POST and no credential in a query", async () => {
      const { client: oauth, calls } = client();
      const grant = await oauth.exchange(c.code, VERIFIER);
      expect(grant.accessToken.length).toBeGreaterThan(0);
      expect(grant.scopes.length).toBeGreaterThan(0);
      expect(grant.scopes.length).toBeLessThanOrEqual(20);
      if (c.expires) expect(grant.expiresAt!.getTime()).toBeGreaterThan(NOW);
      if (c.refresh === "none") expect(grant.refreshToken).toBeUndefined();
      else expect(grant.refreshToken!.length).toBeGreaterThan(0);
      if (!c.tokenHost) {
        expect(calls).toHaveLength(0);
        return;
      }
      expect(calls).toHaveLength(1);
      const call = calls[0]!;
      expect(call.method).toBe("POST");
      expect(call.url.host).toBe(c.tokenHost);
      expect(call.url.search).toBe("");
      expect(call.init?.redirect).toBe("error");
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      if (c.codeIn === "body") {
        expect(form(call).get("code")).toBe(c.code);
        if (c.challengeInUrl) expect(form(call).get("code_verifier")).toBe(VERIFIER);
      } else {
        expect(call.url.pathname).toContain(c.code);
      }
      const authorization = call.headers.get("authorization");
      if (c.clientAuth === "basic") expect(authorization).toMatch(/^Basic /);
      else if (c.clientAuth === "bearer") expect(authorization).toMatch(/^Bearer /);
      else expect(authorization).toBeNull();
      if (c.clientAuth === "body") expect(form(call).get("client_secret")).toBeTruthy();
    });

    it("refuses an empty code without calling out", async () => {
      const { client: oauth, calls } = client();
      await expectFailure(oauth.exchange("", VERIFIER), "auth");
      expect(calls).toHaveLength(0);
    });

    if (c.tokenHost) {
      it.each(Object.entries(FAILURES))(
        "maps a %s exchange to a fixed reason",
        async (mode, reason) => {
          const { client: oauth } = client(mode as Mode);
          await expectFailure(oauth.exchange(c.code, VERIFIER), reason);
        },
      );
    }

    it("refreshes as the provider allows", async () => {
      const { client: oauth, calls } = client();
      const first = await oauth.exchange(c.code, VERIFIER);
      if (c.refresh === "none") {
        await expectFailure(oauth.refresh("anything"), "auth");
        expect(calls.length).toBe(c.tokenHost ? 1 : 0);
        return;
      }
      const next = await oauth.refresh(first.refreshToken!);
      expect(next.accessToken).not.toBe(first.accessToken);
      if (c.refresh === "rotates") expect(next.refreshToken).not.toBe(first.refreshToken);
      else expect(next.refreshToken).toBe(first.refreshToken);
      if (c.expires) expect(next.expiresAt!.getTime()).toBeGreaterThan(NOW);
      if (c.tokenHost) {
        const call = calls.at(-1)!;
        expect(call.url.host).toBe(c.tokenHost);
        expect(call.url.search).toBe("");
        if (c.codeIn === "body") expect(form(call).get("refresh_token")).toBe(first.refreshToken);
        await expectFailure(client("unauthorized").client.refresh(first.refreshToken!), "auth");
        await expectFailure(client("offline").client.refresh(first.refreshToken!), "network");
      }
      await expectFailure(oauth.refresh(""), "auth");
    });

    it("revokes only through a body or header, never a query", async () => {
      const { client: oauth, calls } = client();
      if (!c.revokes) {
        expect(oauth.revoke).toBeUndefined();
        return;
      }
      const grant = await oauth.exchange(c.code, VERIFIER);
      await oauth.revoke!(grant.accessToken);
      if (!c.tokenHost) return;
      const call = calls.at(-1)!;
      expect(call.url.search).toBe("");
      expect(["POST", "DELETE"]).toContain(call.method);
      const carried =
        form(call).get("token") === grant.accessToken ||
        call.headers.get("authorization") === `Bearer ${grant.accessToken}`;
      expect(carried).toBe(true);
      const { client: broken } = client("down");
      await expectFailure(broken.revoke!(grant.accessToken), "provider");
    });
  });
}

// --- Google ---------------------------------------------------------------
oauthConformance({
  name: "google",
  make: (fetcher) =>
    createGoogleOAuthClient({
      clientId: "google-client-id",
      clientSecret: "google-client-secret",
      redirectUri: callback("google"),
      fetch: fetcher,
      clock,
    }),
  respond: (call) => {
    if (call.url.href === "https://oauth2.googleapis.com/token") {
      const body = form(call);
      if (body.get("grant_type") === "authorization_code")
        return json({
          access_token: "google-access-1",
          refresh_token: "google-refresh-1",
          expires_in: 3599,
          scope: GOOGLE_SCOPES.join(" "),
          token_type: "Bearer",
        });
      if (body.get("grant_type") === "refresh_token")
        return json({ access_token: "google-access-2", expires_in: 3599, token_type: "Bearer" });
    }
    if (call.url.href === "https://oauth2.googleapis.com/revoke") return json({});
    return null;
  },
  isToken: (url) => url.host === "oauth2.googleapis.com",
  tokenHost: "oauth2.googleapis.com",
  code: "4/google-code",
  clientAuth: "body",
  challengeInUrl: true,
  redirectInUrl: true,
  codeIn: "body",
  refresh: "keeps",
  revokes: true,
  expires: true,
  forbidden: ["google-client-secret", "4/google-code", "google-access", "google-refresh", LEAK],
});

describe("google specifics", () => {
  const make = (mode: Mode = "ok") => {
    const { fetcher, calls } = stub(
      (call) =>
        call.url.pathname === "/token"
          ? json({ access_token: "a", refresh_token: "r", expires_in: 10, scope: "x y" })
          : json({}),
      () => true,
      mode,
    );
    return {
      client: createGoogleOAuthClient({
        clientId: "id",
        clientSecret: "secret",
        redirectUri: callback("google"),
        fetch: fetcher,
        clock,
      }),
      calls,
    };
  };
  it("asks for an offline grant with forced consent and both read-only scopes", () => {
    const url = new URL(make().client.authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly",
    );
    expect(url.searchParams.get("client_id")).toBe("id");
  });
  it("keeps the refresh token across a refresh that returns none and dates the expiry", async () => {
    const { client, calls } = make();
    const grant = await client.exchange("code", VERIFIER);
    expect(grant).toEqual({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: new Date(NOW + 10_000),
      scopes: ["x", "y"],
    });
    expect(form(calls[0]!).get("client_secret")).toBe("secret");
    expect(form(calls[0]!).get("redirect_uri")).toBe(callback("google"));
    const again = await client.refresh("r");
    expect(again.refreshToken).toBe("r");
    expect(form(calls[1]!).get("grant_type")).toBe("refresh_token");
  });
  it("revokes with the token in the form body", async () => {
    const { client, calls } = make();
    await client.revoke!("tok");
    expect(calls[0]!.url.href).toBe("https://oauth2.googleapis.com/revoke");
    expect(calls[0]!.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(form(calls[0]!).get("token")).toBe("tok");
  });
  it("refuses a bad configuration without echoing it", () => {
    expect(() =>
      createGoogleOAuthClient({ clientId: "", clientSecret: "s", redirectUri: callback("google") }),
    ).toThrow("Google client id is required");
    expect(() =>
      createGoogleOAuthClient({ clientId: "i", clientSecret: "s", redirectUri: "ftp://x" }),
    ).toThrow("Google redirect URI must be an http(s) URL");
  });
});

// --- X ---------------------------------------------------------------------
oauthConformance({
  name: "x",
  make: (fetcher) =>
    createXOAuthClient({
      clientId: "x-client-id",
      clientSecret: "x-client-secret",
      redirectUri: callback("x"),
      fetch: fetcher,
      clock,
    }),
  respond: (call) => {
    if (call.url.href === "https://api.x.com/2/oauth2/token") {
      const body = form(call);
      if (body.get("grant_type") === "authorization_code")
        return json({
          token_type: "bearer",
          expires_in: 7200,
          access_token: "x-access-1",
          scope: X_SCOPES.join(" "),
          refresh_token: "x-refresh-1",
        });
      if (body.get("grant_type") === "refresh_token")
        return json({
          token_type: "bearer",
          expires_in: 7200,
          access_token: "x-access-2",
          scope: X_SCOPES.join(" "),
          refresh_token: "x-refresh-2",
        });
    }
    if (call.url.href === "https://api.x.com/2/oauth2/revoke") return json({ revoked: true });
    return null;
  },
  isToken: (url) => url.host === "api.x.com",
  tokenHost: "api.x.com",
  code: "x-code",
  clientAuth: "basic",
  challengeInUrl: true,
  redirectInUrl: true,
  codeIn: "body",
  refresh: "rotates",
  revokes: true,
  expires: true,
  forbidden: ["x-client-secret", "x-code", "x-access", "x-refresh", LEAK],
});

describe("x specifics", () => {
  it("authenticates as a confidential client and asks for the four scopes", async () => {
    const { fetcher, calls } = stub(
      () => json({ access_token: "a", refresh_token: "r", expires_in: 7200 }),
      () => true,
      "ok",
    );
    const client = createXOAuthClient({
      clientId: "id",
      clientSecret: "secret",
      redirectUri: callback("x"),
      fetch: fetcher,
      clock,
    });
    const url = new URL(client.authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe("tweet.read tweet.write users.read offline.access");
    const grant = await client.exchange("code", VERIFIER);
    expect(grant.expiresAt).toEqual(new Date(NOW + 7200_000));
    expect(grant.scopes).toEqual([...X_SCOPES]);
    expect(calls[0]!.headers.get("authorization")).toBe(
      `Basic ${Buffer.from("id:secret").toString("base64")}`,
    );
    expect(form(calls[0]!).has("client_secret")).toBe(false);
    await client.revoke!("tok");
    expect(form(calls[1]!).get("token_type_hint")).toBe("access_token");
    expect(form(calls[1]!).get("client_id")).toBe("id");
  });
});

// --- LinkedIn --------------------------------------------------------------
oauthConformance({
  name: "linkedin",
  make: (fetcher) =>
    createLinkedInOAuthClient({
      clientId: "li-client-id",
      clientSecret: "li-client-secret",
      redirectUri: callback("linkedin"),
      fetch: fetcher,
      clock,
    }),
  respond: (call) => {
    if (call.url.href === "https://www.linkedin.com/oauth/v2/accessToken")
      return json({
        access_token: "li-access-1",
        expires_in: 5183999,
        scope: "openid,profile,w_member_social",
        token_type: "Bearer",
        id_token: "li-id-token",
      });
    if (call.url.href === "https://www.linkedin.com/oauth/v2/revoke")
      return new Response("", { status: 200 });
    return null;
  },
  isToken: (url) => url.host === "www.linkedin.com",
  tokenHost: "www.linkedin.com",
  code: "li-code",
  clientAuth: "body",
  challengeInUrl: false,
  redirectInUrl: true,
  codeIn: "body",
  refresh: "none",
  revokes: true,
  expires: true,
  forbidden: ["li-client-secret", "li-code", "li-access", "li-id-token", LEAK],
});

describe("linkedin specifics", () => {
  it("expires in 60 days by default and splits comma-separated scopes", async () => {
    const { fetcher } = stub(
      () => json({ access_token: "a", scope: "openid,profile" }),
      () => true,
      "ok",
    );
    const client = createLinkedInOAuthClient({
      clientId: "id",
      clientSecret: "secret",
      redirectUri: callback("linkedin"),
      fetch: fetcher,
      clock,
    });
    const url = new URL(client.authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(url.searchParams.get("scope")).toBe(LINKEDIN_SCOPES.join(" "));
    const grant = await client.exchange("code", VERIFIER);
    expect(grant.expiresAt).toEqual(new Date(NOW + LINKEDIN_TOKEN_SECONDS * 1000));
    expect(grant.scopes).toEqual(["openid", "profile"]);
    expect(grant.refreshToken).toBeUndefined();
  });
});

// --- GitHub App ------------------------------------------------------------
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = rsa.privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const INSTALLATION = "4242";
// Every mint answers a new token, as GitHub does.
let githubMinted = 0;
const githubRespond = (call: Call) => {
  if (
    call.url.href === `https://api.github.com/app/installations/${INSTALLATION}/access_tokens` &&
    call.method === "POST"
  ) {
    githubMinted += 1;
    return json(
      {
        token: `ghs_installation_${githubMinted}`,
        expires_at: new Date(NOW + 3600_000).toISOString(),
        permissions: { contents: "write", pull_requests: "write", metadata: "read" },
        repository_selection: "selected",
      },
      201,
    );
  }
  if (call.url.href === "https://api.github.com/installation/token" && call.method === "DELETE")
    return new Response(null, { status: 204 });
  return null;
};
oauthConformance({
  name: "github app",
  make: (fetcher) =>
    createGitHubAppClient({
      appId: "12",
      privateKey: PEM,
      slug: "hush-dev",
      fetch: fetcher,
      clock,
    }),
  respond: githubRespond,
  isToken: (url) => url.host === "api.github.com",
  tokenHost: "api.github.com",
  code: INSTALLATION,
  clientAuth: "bearer",
  challengeInUrl: false,
  redirectInUrl: false,
  codeIn: "path",
  refresh: "mints",
  revokes: true,
  expires: true,
  forbidden: ["ghs_installation", "PRIVATE KEY", LEAK],
});

describe("github app specifics", () => {
  const make = (mode: Mode = "ok") => {
    const { fetcher, calls } = stub(
      githubRespond,
      (url) => url.pathname.endsWith("/access_tokens"),
      mode,
    );
    return {
      client: createGitHubAppClient({
        appId: "12",
        privateKey: PEM,
        slug: "hush-dev",
        fetch: fetcher,
        clock,
      }),
      calls,
    };
  };
  it("sends the owner to the install page with the state", () => {
    const url = new URL(make().client.authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("https://github.com/apps/hush-dev/installations/new");
    expect([...url.searchParams.entries()]).toEqual([["state", STATE]]);
  });
  it("mints an installation token with a verifiable ten-minute app JWT", async () => {
    const { client, calls } = make();
    const grant = await client.exchange(INSTALLATION, "");
    expect(grant.refreshToken).toBe(INSTALLATION);
    expect(grant.expiresAt).toEqual(new Date(NOW + 3600_000));
    expect(grant.scopes).toEqual(["contents:write", "metadata:read", "pull_requests:write"]);
    const call = calls[0]!;
    expect(call.headers.get("accept")).toBe("application/vnd.github+json");
    expect(call.headers.get("x-github-api-version")).toBe("2022-11-28");
    const jwt = call.headers.get("authorization")!.replace("Bearer ", "");
    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(payload.iss).toBe("12");
    expect(payload.iat).toBe(Math.floor(NOW / 1000) - 60);
    expect(payload.exp - payload.iat).toBe(600);
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${claims}`)
        .end()
        .verify(rsa.publicKey, Buffer.from(signature, "base64url")),
    ).toBe(true);
  });
  it("refuses anything but an installation id before calling out", async () => {
    const { client, calls } = make();
    for (const bad of ["", "abc", "12 34", "../app", "1".repeat(21)]) {
      await expect(client.exchange(bad, "")).rejects.toThrow(failed("auth"));
      await expect(client.refresh(bad)).rejects.toThrow(failed("auth"));
    }
    expect(calls).toHaveLength(0);
  });
  it("treats a spent quota as a rate limit", async () => {
    const { fetcher } = stub(
      () => new Response(LEAK, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
      () => false,
      "ok",
    );
    const client = createGitHubAppClient({
      appId: "12",
      privateKey: PEM,
      slug: "hush-dev",
      fetch: fetcher,
    });
    const failure = await client.exchange(INSTALLATION, "").catch((error: DeliveryError) => error);
    expect((failure as DeliveryError).reason).toBe("rate_limit");
  });
  it("accepts a base64 PEM and refuses other keys without echoing them", () => {
    const base64 = Buffer.from(PEM).toString("base64");
    expect(decodeGitHubPrivateKey(base64)).toBe(PEM.trim());
    expect(() =>
      createGitHubAppClient({ appId: "12", privateKey: base64, slug: "hush-dev" }),
    ).not.toThrow();
    const secretish = "not-a-key-at-all-secret";
    for (const bad of [secretish, Buffer.from(secretish).toString("base64")]) {
      const failure = (() => {
        try {
          createGitHubAppClient({ appId: "12", privateKey: bad, slug: "hush-dev" });
          return null;
        } catch (error) {
          return error as Error;
        }
      })();
      expect(failure?.message).toBe("GitHub App private key must be PEM");
      expect(String(failure)).not.toContain(secretish);
    }
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(() =>
      createGitHubAppClient({
        appId: "12",
        privateKey: ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        slug: "hush-dev",
      }),
    ).toThrow("GitHub App private key must be RSA");
    expect(() => createGitHubAppClient({ appId: "x", privateKey: PEM, slug: "hush-dev" })).toThrow(
      "GitHub App id must be a number",
    );
    expect(() => createGitHubAppClient({ appId: "12", privateKey: PEM, slug: "bad slug" })).toThrow(
      "GitHub App slug must be a URL slug",
    );
  });
});

// --- WordPress.com ---------------------------------------------------------
oauthConformance({
  name: "wordpress.com",
  make: (fetcher) =>
    createWordPressComOAuthClient({
      clientId: "wpc-client-id",
      clientSecret: "wpc-client-secret",
      redirectUri: callback("wordpress_com"),
      fetch: fetcher,
    }),
  respond: (call) =>
    call.url.href === "https://public-api.wordpress.com/oauth2/token"
      ? json({
          access_token: "wpc-access-1",
          token_type: "bearer",
          blog_id: "123",
          blog_url: "https://blog.example.test",
          scope: "posts media",
        })
      : null,
  isToken: (url) => url.pathname === "/oauth2/token",
  tokenHost: "public-api.wordpress.com",
  code: "wpc-code",
  clientAuth: "body",
  challengeInUrl: false,
  redirectInUrl: true,
  codeIn: "body",
  refresh: "none",
  revokes: false,
  expires: false,
  forbidden: ["wpc-client-secret", "wpc-code", "wpc-access", LEAK],
});

describe("wordpress.com specifics", () => {
  it("asks for posts and media and keeps no site id in the grant", async () => {
    const { fetcher } = stub(
      () => json({ access_token: "a", blog_id: "9" }),
      () => true,
      "ok",
    );
    const client = createWordPressComOAuthClient({
      clientId: "id",
      clientSecret: "secret",
      redirectUri: callback("wordpress_com"),
      fetch: fetcher,
    });
    const url = new URL(client.authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("https://public-api.wordpress.com/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe(WORDPRESS_COM_SCOPES.join(" "));
    expect(await client.exchange("code", "")).toEqual({
      accessToken: "a",
      scopes: ["posts", "media"],
    });
  });
});

// --- Fake ------------------------------------------------------------------
oauthConformance({
  name: "fake",
  make: () =>
    createFakeOAuthClient({
      callbackUrl: "http://127.0.0.1:3100/connections/callback/fake",
      clock,
    }),
  respond: null,
  isToken: () => false,
  tokenHost: null,
  code: FAKE_CODE,
  clientAuth: "none",
  challengeInUrl: false,
  redirectInUrl: false,
  codeIn: "body",
  refresh: "rotates",
  revokes: true,
  expires: true,
  forbidden: [LEAK],
});

describe("fake specifics", () => {
  const client = () =>
    createFakeOAuthClient({
      callbackUrl: "http://127.0.0.1:3100/connections/callback/fake",
      clock,
    });
  it("points the browser at the API's own callback with the fixed code", () => {
    const url = new URL(client().authorizeUrl(STATE, CHALLENGE));
    expect(url.origin + url.pathname).toBe("http://127.0.0.1:3100/connections/callback/fake");
    expect([...url.searchParams.entries()]).toEqual([
      ["code", "fake-ok"],
      ["state", STATE],
    ]);
    expect(() => createFakeOAuthClient({ callbackUrl: "not a url" })).toThrow("http(s)");
  });
  it("demands the fixed code and a well-formed verifier, deterministically", async () => {
    const fake = client();
    await expect(fake.exchange("other", VERIFIER)).rejects.toThrow(failed("auth"));
    await expect(fake.exchange(FAKE_CODE, "short")).rejects.toThrow(failed("auth"));
    const grant = await fake.exchange(FAKE_CODE, VERIFIER);
    expect(grant).toEqual(await client().exchange(FAKE_CODE, VERIFIER));
    expect(grant.expiresAt).toEqual(new Date(NOW + 3600_000));
    expect(grant.scopes).toEqual(["fake"]);
    const other = await fake.exchange(FAKE_CODE, createCodeVerifier());
    expect(other.accessToken).not.toBe(grant.accessToken);
  });
  it("rotates its refresh token and refuses one that was revoked", async () => {
    const fake = client();
    const first = await fake.exchange(FAKE_CODE, VERIFIER);
    const second = await fake.refresh(first.refreshToken!);
    const third = await fake.refresh(second.refreshToken!);
    expect(new Set([first.refreshToken, second.refreshToken, third.refreshToken]).size).toBe(3);
    expect(new Set([first.accessToken, second.accessToken, third.accessToken]).size).toBe(3);
    await fake.revoke!(third.refreshToken!);
    await expect(fake.refresh(third.refreshToken!)).rejects.toThrow(failed("auth"));
    await expect(fake.refresh("fake-refresh-forged")).rejects.toThrow(failed("auth"));
  });
  it("ends the whole grant when revoked by its access token, as core revokes", async () => {
    const fake = client();
    const first = await fake.exchange(FAKE_CODE, VERIFIER);
    const second = await fake.refresh(first.refreshToken!);
    await fake.revoke!(second.accessToken);
    await expect(fake.refresh(second.refreshToken!)).rejects.toThrow(failed("auth"));
    await expect(fake.refresh(first.refreshToken!)).rejects.toThrow(failed("auth"));
    // Another owner's grant is untouched, and an unknown token is nothing to revoke.
    const other = await fake.exchange(FAKE_CODE, createCodeVerifier());
    await fake.revoke!("never-issued");
    expect((await fake.refresh(other.refreshToken!)).accessToken).not.toBe(other.accessToken);
  });
});

// --- WordPress (application passwords over hush://) ------------------------
describe("wordpress application-password client", () => {
  const client = () => createWordPressOAuthClient();
  const SITE = "https://blog.example.test/press";

  it("builds the site's authorize-application page with the hush:// success URL", () => {
    const url = new URL(client().authorizeUrl(STATE, CHALLENGE, `${SITE}/`));
    expect(url.origin + url.pathname).toBe(`${SITE}/wp-admin/authorize-application.php`);
    expect(url.searchParams.get("app_id")).toBe(WORDPRESS_APP_ID);
    expect(url.searchParams.get("success_url")).toBe(`${WORDPRESS_SUCCESS_URL}?state=${STATE}`);
    expect(url.searchParams.has("code_challenge")).toBe(false);
    expect(url.searchParams.has("redirect_uri")).toBe(false);
    // The shown name carries a tag of the state, so a reconnect never reuses a name WordPress has.
    const name = url.searchParams.get("app_name")!;
    expect(name).toMatch(/^Hush [0-9a-f]{6}$/);
    expect(
      new URL(client().authorizeUrl("1.2.other-state.mac", CHALLENGE, SITE)).searchParams.get(
        "app_name",
      ),
    ).not.toBe(name);
    expect(
      new URL(
        createWordPressOAuthClient({ appName: "Hush Dev" }).authorizeUrl(STATE, CHALLENGE, SITE),
      ).searchParams.get("app_name"),
    ).toMatch(/^Hush Dev [0-9a-f]{6}$/);
    // What WordPress appends after approval parses back on the desktop's side of the link.
    const back = new URL(
      `${url.searchParams.get("success_url")}&site_url=${encodeURIComponent(SITE)}&user_login=hush&password=abcd+efgh`,
    );
    expect(back.searchParams.get("state")).toBe(STATE);
    expect(back.searchParams.get("password")).toBe("abcd efgh");
  });

  it("refuses a site that is not a public https URL, and a state the redirect would mangle", () => {
    const wordpress = client();
    for (const bad of [
      undefined,
      "",
      "http://blog.example.test",
      "https://blog.example.test/?q=1",
      "https://blog.example.test/#top",
      "https://user:pw@blog.example.test",
      "https://localhost",
      "https://10.0.0.8",
      "https://blog.example.test:8443",
      `https://${"a".repeat(200)}.example.test`,
      "not a url",
    ]) {
      expect(wordPressSiteUrl(bad)).toBeNull();
      const failure = (() => {
        try {
          wordpress.authorizeUrl(STATE, CHALLENGE, bad);
          return null;
        } catch (error) {
          return error as DeliveryError;
        }
      })();
      expect(failure?.reason).toBe("provider");
      expect(String(failure)).not.toContain("example");
    }
    expect(wordPressSiteUrl("https://Blog.Example.test/press///")).toBe(
      "https://blog.example.test/press",
    );
    for (const state of ["with space", "a+b", "a=b", "a&b", "a%2Fb", "", "1.2.三.mac"]) {
      expect(() => wordpress.authorizeUrl(state, CHALLENGE, SITE)).toThrow(failed("provider"));
    }
  });

  it("has no code to exchange, no refresh and no revoke, and never calls out", async () => {
    const wordpress = client();
    expect(wordpress.provider).toBe("wordpress");
    await expect(wordpress.exchange("any-code", VERIFIER)).rejects.toThrow(failed("auth"));
    await expect(wordpress.refresh("any-token")).rejects.toThrow(failed("auth"));
    expect(wordpress.revoke).toBeUndefined();
  });
});

describe("pkce helpers", () => {
  it("make RFC 7636 verifiers and S256 challenges", () => {
    const verifier = createCodeVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createCodeVerifier()).not.toBe(verifier);
    // RFC 7636 appendix B.
    expect(codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});
