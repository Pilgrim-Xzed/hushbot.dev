import { createHmac } from "node:crypto";
import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import {
  createGhostCmsPublisher,
  GHOST_ACCEPT_VERSION,
  GHOST_SITE_DESTINATION,
  GHOST_TOKEN_TTL_S,
  ghostAdminToken,
} from "./ghost-cms.js";
import type { StubFetch } from "./publisher-conformance.js";
import {
  cmsPublisherConformance,
  createStubFetch,
  createStubSafeFetch,
  expectFailure,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";

const KEY_ID = "64a1b2c3d4e5f60718293a4b";
const KEY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SECRET = `${KEY_ID}:${KEY_SECRET}`;
const SITE = "https://blog.example.com";
const now = () => new Date("2026-01-02T00:00:00.000Z");

interface Post {
  id: string;
  slug: string;
  status: string;
  url: string;
  updated_at: string;
  fields: Record<string, unknown>;
}

/** Decodes and verifies a Ghost admin JWT against the integration secret. */
function decodeToken(header: string | null) {
  expect(header?.startsWith("Ghost ")).toBe(true);
  const token = (header ?? "").slice("Ghost ".length);
  const [head = "", payload = "", signature = ""] = token.split(".");
  const expected = createHmac("sha256", Buffer.from(KEY_SECRET, "hex"))
    .update(`${head}.${payload}`)
    .digest("base64url");
  expect(signature).toBe(expected);
  return {
    header: JSON.parse(Buffer.from(head, "base64url").toString()) as Record<string, string>,
    payload: JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<
      string,
      number | string
    >,
  };
}

async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, target: SITE };
  const connection = await storeConnection(vault, blob);
  const posts: Post[] = [];
  const gone = new Set<string>();
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== SITE) return undefined;
    const path = call.url.pathname;
    if (!call.headers.get("authorization")?.startsWith("Ghost ")) return { status: 401, json: {} };
    if (call.method === "GET" && path === "/ghost/api/admin/site/") {
      return { json: { site: { title: "Owner blog", url: SITE } } };
    }
    const bySlug = /^\/ghost\/api\/admin\/posts\/slug\/([^/]+)\/$/.exec(path);
    if (call.method === "GET" && bySlug) {
      const post = posts.find((entry) => entry.slug === decodeURIComponent(bySlug[1] ?? ""));
      if (!post || gone.has(post.id))
        return { status: 404, json: { errors: [{ type: "NotFoundError" }] } };
      return { json: { posts: [post] } };
    }
    if (call.method === "POST" && path === "/ghost/api/admin/posts/") {
      const [fields] = (call.json as { posts: Record<string, unknown>[] }).posts;
      const post: Post = {
        id: `${posts.length}${"a".repeat(23)}`,
        slug: String(fields?.slug ?? ""),
        status: String(fields?.status ?? "draft"),
        url: `${SITE}/${String(fields?.slug ?? "")}/`,
        updated_at: "2026-01-02T00:00:00.000Z",
        fields: fields ?? {},
      };
      posts.push(post);
      return { status: 201, json: { posts: [post] } };
    }
    const byId = /^\/ghost\/api\/admin\/posts\/([a-f0-9]+)\/$/.exec(path);
    if (byId) {
      const post = posts.find((entry) => entry.id === byId[1]);
      if (!post || gone.has(post.id)) {
        return { status: 404, json: { errors: [{ type: "NotFoundError" }] } };
      }
      if (call.method === "GET") return { json: { posts: [post] } };
      if (call.method === "PUT") {
        const [fields] = (call.json as { posts: Record<string, unknown>[] }).posts;
        if (fields?.updated_at !== post.updated_at) {
          return { status: 409, json: { errors: [{ type: "UpdateCollisionError" }] } };
        }
        Object.assign(post.fields, fields);
        if (typeof fields.status === "string") post.status = fields.status;
        post.updated_at = "2026-01-03T00:00:00.000Z";
        return { json: { posts: [post] } };
      }
    }
    return undefined;
  });
  const { safeFetch, pages } = createStubSafeFetch();
  const publisher = createGhostCmsPublisher({ vault, safeFetch, fetch: stub.fetch, now });
  return {
    publisher,
    connection,
    vault,
    secret: KEY_SECRET,
    stub,
    pages,
    posts,
    writes: () => stub.calls.filter((c) => c.method === "POST").length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    isLive: (remoteId: string) =>
      posts.some((post) => post.id === remoteId && post.status === "published"),
  };
}

cmsPublisherConformance("ghost", make);

describe("ghost-cms", () => {
  it("signs a five-minute admin token for the integration key", () => {
    const { header, payload } = decodeToken(`Ghost ${ghostAdminToken(SECRET, now())}`);
    expect(header).toEqual({ alg: "HS256", typ: "JWT", kid: KEY_ID });
    const iat = Math.floor(now().getTime() / 1000);
    expect(payload).toEqual({ iat, exp: iat + GHOST_TOKEN_TTL_S, aud: "/admin/" });
    expect(() => ghostAdminToken("not-a-key", now())).toThrow(
      expect.objectContaining({ reason: "auth" }),
    );
  });
  it("sends the token and version on every call and creates from html", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      destination: GHOST_SITE_DESTINATION,
      article: { title: "Hi", slug: "hi", body: "<p>x</p>", summary: "s", tags: ["news"] },
      mapping: {},
      status: { at: new Date("2027-01-01T00:00:00.000Z") },
      idempotencyKey: "k",
    });
    for (const call of target.stub.calls) {
      decodeToken(call.headers.get("authorization"));
      expect(call.headers.get("accept-version")).toBe(GHOST_ACCEPT_VERSION);
    }
    const create = target.stub.calls.find((c) => c.method === "POST");
    expect(create?.url.search).toBe("?source=html");
    expect(create?.json).toEqual({
      posts: [
        {
          title: "Hi",
          slug: "hi",
          html: "<p>x</p>",
          custom_excerpt: "s",
          tags: [{ name: "news" }],
          status: "scheduled",
          published_at: "2027-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(receipt).toEqual({
      remoteId: target.posts[0]?.id,
      url: `${SITE}/hi/`,
      status: "scheduled",
    });
  });
  it("edits with the current updated_at and applies meta natively", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    expect(target.posts[0]?.status).toBe("published");
    expect(
      await target.publisher.updateMeta?.({
        connection: target.connection,
        destination: "site",
        remoteId,
        meta: { title: "Meta", description: "Desc" },
      }),
    ).toBe("applied");
    expect(target.posts[0]?.fields).toMatchObject({ meta_title: "Meta", meta_description: "Desc" });
    const edited = await target.publisher.update({
      connection: target.connection,
      destination: "site",
      remoteId,
      article: { title: "Hi 2", slug: "hi", body: "<p>y</p>" },
      mapping: {},
    });
    expect(edited.url).toBe(`${SITE}/hi/`);
    expect(target.posts[0]?.fields).toMatchObject({ title: "Hi 2", html: "<p>y</p>" });
  });
  it("unpublishes with the post's current updated_at, read first", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    const before = target.stub.calls.length;
    await target.publisher.unpublish({
      connection: target.connection,
      destination: "site",
      remoteId,
    });
    const [read, write] = target.stub.calls.slice(before);
    expect(read?.method).toBe("GET");
    expect(read?.url.href).toBe(
      `${SITE}/ghost/api/admin/posts/${remoteId}/?fields=id,url,status,updated_at`,
    );
    expect(write?.method).toBe("PUT");
    expect(write?.url.href).toBe(`${SITE}/ghost/api/admin/posts/${remoteId}/`);
    expect(write?.json).toEqual({
      posts: [{ status: "draft", updated_at: "2026-01-02T00:00:00.000Z" }],
    });
    expect(target.posts[0]?.status).toBe("draft");
    // A draft is already off the site: one read, no write.
    const after = target.stub.calls.length;
    await target.publisher.unpublish({
      connection: target.connection,
      destination: "site",
      remoteId,
    });
    expect(target.stub.calls.slice(after).map((call) => call.method)).toEqual(["GET"]);
  });
  it("counts only Ghost's own NotFoundError as gone, never another 404", async () => {
    const target = await make();
    const answer = (reply: { status: number; json?: unknown; text?: string }) => {
      const stub = createStubFetch(() => reply);
      return {
        stub,
        done: createGhostCmsPublisher({
          vault: target.vault,
          safeFetch: createStubSafeFetch().safeFetch,
          fetch: stub.fetch,
          now,
        }).unpublish({ connection: target.connection, destination: "site", remoteId: "abc123" }),
      };
    };
    const gone = answer({ status: 404, json: { errors: [{ type: "NotFoundError" }] } });
    await gone.done;
    expect(gone.stub.calls.map((call) => call.method)).toEqual(["GET"]);
    for (const reply of [
      { status: 404, text: "<html>Not Found</html>" },
      { status: 404, json: { errors: [{ type: "NoPermissionError" }] } },
    ]) {
      const foreign = answer(reply);
      await expectFailure(foreign.done, "provider", KEY_SECRET);
      expect(foreign.stub.calls.map((call) => call.method)).toEqual(["GET"]);
    }
  });
  it("reports an edit collision as the provider's, to try again", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    // Someone saves the post between the read and the write.
    const raced: typeof fetch = async (input, init) => {
      const response = await target.stub.fetch(input, init);
      const post = target.posts[0];
      if ((init?.method ?? "GET") === "GET" && post) post.updated_at = "2026-01-04T00:00:00.000Z";
      return response;
    };
    const racing = createGhostCmsPublisher({
      vault: target.vault,
      safeFetch: createStubSafeFetch().safeFetch,
      fetch: raced,
      now,
    });
    await expectFailure(
      racing.unpublish({ connection: target.connection, destination: "site", remoteId }),
      "provider",
      KEY_SECRET,
    );
    expect(target.posts[0]?.status).toBe("published");
  });
  it("refuses a malformed key before any call", async () => {
    const vault = createMemoryVault();
    const connection = await storeConnection(vault, { accessToken: "oops", target: SITE });
    const stub = createStubFetch(() => ({ json: {} }));
    const publisher = createGhostCmsPublisher({
      vault,
      safeFetch: createStubSafeFetch().safeFetch,
      fetch: stub.fetch,
    });
    await expectFailure(publisher.destinations(connection), "auth", "oops");
    expect(stub.calls).toHaveLength(0);
  });
});
