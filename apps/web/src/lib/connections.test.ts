import type { ConnectionProvider, StandingGrant } from "@hush/contracts";
import { CONNECTION_PROVIDERS } from "@hush/contracts";
import { afterEach, expect, test, vi } from "vitest";
import {
  CONNECTION_LINKEDIN_EXPIRED,
  CONNECTION_WORDPRESS,
  CONNECTION_X,
  DESTINATION_BLOG,
  DESTINATION_X,
  DESTINATIONS,
  FEED_DELIVERING,
  FEED_FAILED_API,
  FEED_PUBLISHED_API,
  FEED_SHIPPED,
  FEED_WAITING,
  GRANT_DRAFTS,
} from "../test-marketing";
import {
  availableProviders,
  deliveryState,
  destinationName,
  destinationsFor,
  grantActive,
  grantScopeFor,
  grantScopeName,
  inFlight,
  liveConnections,
  openAuthorizeUrl,
  tokenFields,
  tokenInput,
} from "./connections";

afterEach(() => vi.unstubAllGlobals());

test("a destination shows its name, or its target id once the list moved on", () => {
  expect(destinationName(DESTINATIONS, DESTINATION_BLOG.id)).toBe("Morrow blog");
  expect(destinationName([], "conn-wp:site")).toBe("site");
  // A Search Console site keeps everything after the first colon.
  expect(destinationName([], "conn-g:sc-domain:example.test")).toBe("sc-domain:example.test");
  expect(destinationName(DESTINATIONS, undefined)).toBeNull();
});

test("a channel is offered only the destinations that can carry it", () => {
  expect(destinationsFor(DESTINATIONS, "x")).toEqual([DESTINATION_X]);
  expect(destinationsFor(DESTINATIONS, "cms")).toEqual([DESTINATION_BLOG]);
  expect(destinationsFor(DESTINATIONS, "linkedin")).toEqual([]);
  expect(destinationsFor(DESTINATIONS, "reddit")).toEqual([]);
});

test("only cms and repo items may ask for a standing grant", () => {
  expect(grantScopeFor("cms")).toBe("cms_drafts");
  expect(grantScopeFor("repo")).toBe("repo_prs");
  // X posts and live articles go out only under the Autopilot card's mandates, never a card's grant.
  expect(grantScopeFor("x")).toBeNull();
  expect(grantScopeFor("linkedin")).toBeNull();
});

test("every grant scope has a name, the autopilot mandates included", () => {
  expect(grantScopeName("cms_drafts")).toBe("Drafts");
  expect(grantScopeName("repo_prs")).toBe("Pull requests");
  expect(grantScopeName("x_posts")).toBe("X autopilot");
  expect(grantScopeName("cms_publish")).toBe("Articles autopilot");
});

test("a grant is active until it is revoked or runs out", () => {
  const now = new Date("2026-10-11T00:00:00.000Z");
  expect(grantActive(GRANT_DRAFTS, now)).toBe(true);
  expect(grantActive(GRANT_DRAFTS, new Date("2026-11-10T00:00:00.000Z"))).toBe(false);
  const revoked: StandingGrant = { ...GRANT_DRAFTS, revokedAt: "2026-10-10T09:00:00.000Z" };
  expect(grantActive(revoked, now)).toBe(false);
});

test("delivery states belong to api items alone", () => {
  expect(deliveryState(FEED_DELIVERING)).toBe("delivering");
  expect(deliveryState({ ...FEED_DELIVERING, status: "authorized" })).toBe("delivering");
  expect(deliveryState({ ...FEED_DELIVERING, status: "scheduled" })).toBe("scheduled");
  expect(deliveryState(FEED_FAILED_API)).toBe("failed");
  expect(deliveryState(FEED_PUBLISHED_API)).toBe("published");
  expect(deliveryState({ ...FEED_PUBLISHED_API, status: "draft" })).toBe("draft");
  // The owner's own rows and a shipped handoff read by their own words.
  expect(deliveryState(FEED_WAITING[0]!)).toBeNull();
  expect(deliveryState(FEED_SHIPPED[0]!)).toBeNull();
  expect(deliveryState({ ...FEED_DELIVERING, status: "waiting" })).toBeNull();
  expect(inFlight(FEED_DELIVERING)).toBe(true);
  expect(inFlight(FEED_FAILED_API)).toBe(false);
  expect(inFlight(FEED_WAITING[0]!)).toBe(false);
});

test("the view lists connected and expired connections newest first, never pending or revoked", () => {
  const pending = { ...CONNECTION_X, id: "conn-pending", status: "pending" as const };
  const revoked = {
    ...CONNECTION_WORDPRESS,
    id: "conn-gone",
    status: "revoked" as const,
    revokedAt: "2026-10-10T08:00:00.000Z",
  };
  expect(
    liveConnections([
      CONNECTION_WORDPRESS,
      pending,
      CONNECTION_LINKEDIN_EXPIRED,
      revoked,
      CONNECTION_X,
    ]).map((connection) => connection.id),
  ).toEqual(["conn-x", "conn-wp", "conn-li"]);
});

test("available providers follow the catalog order and leave out the ones already listed", () => {
  const providers: ConnectionProvider[] = ["fake", "wordpress", "linkedin", "x", "google"];
  expect(availableProviders(providers, [])).toEqual([
    "google",
    "x",
    "linkedin",
    "wordpress",
    "fake",
  ]);
  // Connected and expired providers have their own rows; a pending flow does not.
  expect(
    availableProviders(providers, [
      CONNECTION_X,
      CONNECTION_LINKEDIN_EXPIRED,
      { ...CONNECTION_WORDPRESS, status: "pending" },
    ]),
  ).toEqual(["google", "wordpress", "fake"]);
  expect(availableProviders([], [CONNECTION_X])).toEqual([]);
});

test("the paste form asks each token provider for exactly its fields, the property first", () => {
  expect(tokenFields("wordpress")).toEqual([
    { id: "target", label: "Site URL", secret: false },
    { id: "login", label: "Username", secret: false },
    { id: "password", label: "Application password", secret: true },
  ]);
  expect(tokenFields("shopify")).toEqual([
    { id: "target", label: "Shop domain", secret: false },
    { id: "secret", label: "Admin API access token", secret: true },
  ]);
  expect(tokenFields("webflow")).toEqual([{ id: "secret", label: "Site token", secret: true }]);
  expect(tokenFields("notion")).toEqual([
    { id: "secret", label: "Integration token", secret: true },
  ]);
  for (const provider of CONNECTION_PROVIDERS) {
    const fields = tokenFields(provider);
    expect(fields.filter((field) => field.secret).length).toBe(1);
    expect(fields.at(-1)?.secret).toBe(true);
  }
});

test("a WordPress paste joins login and password; the others send the key as typed", () => {
  expect(
    tokenInput("test-cmo", "wordpress", {
      target: " https://blog.example.test ",
      login: "editor",
      password: "abcd efgh ijkl",
    }),
  ).toEqual({
    input: {
      botId: "test-cmo",
      provider: "wordpress",
      secret: "editor:abcd efgh ijkl",
      target: "https://blog.example.test",
    },
  });
  expect(tokenInput("test-cmo", "webflow", { secret: "wf-token\n" })).toEqual({
    input: { botId: "test-cmo", provider: "webflow", secret: "wf-token" },
  });
});

test("an incomplete form has no issue to show yet; a wrong property has the contract's words", () => {
  expect(tokenInput("test-cmo", "wordpress", { target: "https://blog.example.test" })).toEqual({
    issue: null,
  });
  expect(tokenInput("test-cmo", "shopify", { secret: "shpat" })).toEqual({ issue: null });
  expect(
    tokenInput("test-cmo", "wordpress", {
      target: "http://blog.example.test",
      login: "editor",
      password: "abcd",
    }),
  ).toEqual({ issue: "Must be an https URL" });
  expect(tokenInput("test-cmo", "shopify", { target: "not a domain", secret: "shpat" })).toEqual({
    issue: "Must be a domain",
  });
  // A key never travels to a browser-only provider.
  expect(tokenInput("test-cmo", "x", { secret: "token" })).toEqual({
    issue: "Connects in the browser",
  });
});

test("an authorize URL opens in a new tab only when it is a web address", () => {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  expect(openAuthorizeUrl("https://accounts.example.test/authorize?state=abc")).toBe(true);
  expect(
    openAuthorizeUrl("http://127.0.0.1:5175/connections/callback/fake?code=fake-ok&state=abc"),
  ).toBe(true);
  expect(openAuthorizeUrl("javascript:alert(1)")).toBe(false);
  expect(openAuthorizeUrl("hush://connections/wordpress")).toBe(false);
  expect(open.mock.calls).toEqual([
    ["https://accounts.example.test/authorize?state=abc", "_blank", "noopener"],
    [
      "http://127.0.0.1:5175/connections/callback/fake?code=fake-ok&state=abc",
      "_blank",
      "noopener",
    ],
  ]);
});
