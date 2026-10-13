import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import {
  createLinkedInSocialPublisher,
  escapeLinkedInText,
  LINKEDIN_VERSION,
} from "./linkedin-social.js";
import type { StubFetch } from "./publisher-conformance.js";
import {
  createStubFetch,
  expectFailure,
  socialPublisherConformance,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";

const SECRET = "linkedin-member-token-abcdef";
const now = () => new Date("2026-01-02T00:00:00.000Z");

async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, expiresAt: "2026-03-01T00:00:00.000Z" };
  const connection = await storeConnection(vault, blob);
  const posts = new Map<string, Record<string, unknown>>();
  const gone = new Set<string>();
  let next = 7000000000000000001n;
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== "https://api.linkedin.com") return undefined;
    if (call.method === "GET" && call.url.pathname === "/v2/userinfo") {
      return { json: { sub: "AbC123", name: "Owner Person" } };
    }
    if (call.method === "POST" && call.url.pathname === "/rest/posts") {
      const urn = `urn:li:share:${next++}`;
      posts.set(urn, call.json as Record<string, unknown>);
      return { status: 201, headers: { "x-restli-id": urn } };
    }
    const lookup = /^\/rest\/posts\/(.+)$/.exec(call.url.pathname);
    if (call.method === "GET" && lookup) {
      const urn = decodeURIComponent(lookup[1] ?? "");
      if (!posts.has(urn) || gone.has(urn)) return { status: 404, json: { status: 404 } };
      return { json: { id: urn, ...posts.get(urn) } };
    }
    return undefined;
  });
  const publisher = createLinkedInSocialPublisher({ vault, fetch: stub.fetch, now });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    posts,
    writes: () => stub.calls.filter((c) => c.method === "POST").length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    remoteIdPattern: /^urn:li:(?:activity|share|ugcPost):\d{1,30}$/,
  };
}

socialPublisherConformance("linkedin", make);

describe("linkedin-social", () => {
  it("posts as the member from userinfo with the versioned headers", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      text: "Hello (world) @you",
      parts: ["Part two"],
      idempotencyKey: "one",
    });
    const post = target.posts.get(receipt.remoteId);
    expect(post).toMatchObject({
      author: "urn:li:person:AbC123",
      commentary: "Hello \\(world\\) \\@you\n\nPart two",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
      distribution: { feedDistribution: "MAIN_FEED" },
    });
    const create = target.stub.calls.find((c) => c.method === "POST");
    expect(create?.headers.get("linkedin-version")).toBe(LINKEDIN_VERSION);
    expect(create?.headers.get("x-restli-protocol-version")).toBe("2.0.0");
    expect(create?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });
  it("escapes the little-text reserved characters", () => {
    expect(escapeLinkedInText("a_b*c~d|e{f}g[h]i<j>k\\l")).toBe(
      "a\\_b\\*c\\~d\\|e\\{f\\}g\\[h\\]i\\<j\\>k\\\\l",
    );
    expect(escapeLinkedInText("#hashtag stays")).toBe("#hashtag stays");
  });
  it("costs nothing, has no metrics yet, and labels by name", async () => {
    const target = await make();
    expect(target.publisher.estimateCents({ text: "x https://a.example" })).toBe(0);
    expect(
      await target.publisher.metrics?.({
        connection: target.connection,
        remoteId: "urn:li:share:1",
      }),
    ).toBeNull();
    expect(await target.publisher.label(target.connection)).toBe("Owner Person");
  });
  it("refuses a receipt that is not a post urn", async () => {
    const vault = createMemoryVault();
    const connection = await storeConnection(vault, { accessToken: SECRET });
    const stub = createStubFetch((call) => {
      if (call.url.pathname === "/v2/userinfo") return { json: { sub: "s" } };
      return { status: 201, headers: { "x-restli-id": "nope" } };
    });
    const publisher = createLinkedInSocialPublisher({ vault, fetch: stub.fetch });
    await expectFailure(
      publisher.publish({ connection, text: "x", idempotencyKey: "k" }),
      "provider",
      SECRET,
    );
    await expectFailure(publisher.verify({ connection, remoteId: "nope" }), "provider", SECRET);
  });
});
