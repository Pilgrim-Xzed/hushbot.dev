import { createMemoryVault } from "@hush/core";
import { describe, expect, it } from "vitest";
import type { StubFetch } from "./publisher-conformance.js";
import {
  cmsPublisherConformance,
  createStubFetch,
  createStubSafeFetch,
  expectFailure,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";
import { createWordPressCmsPublisher, WORDPRESS_SITE_DESTINATION } from "./wordpress-cms.js";

const LOGIN = "editor";
const PASSWORD = "abcd EFGH ijkl MNOP qrst uvwx";
const SECRET = `${LOGIN}:${PASSWORD}`;
const SITE = "https://blog.example.com";
const BASIC = `Basic ${Buffer.from(SECRET).toString("base64")}`;

interface Post {
  id: number;
  slug: string;
  status: string;
  link: string;
  meta: Record<string, unknown>;
}

/**
 * A tiny WordPress REST API: posts by slug, create, patch (status included,
 * answering the post as WordPress does), meta only when the plugin
 * registered it; a removed post answers 404 rest_post_invalid_id.
 */
async function make(options: { plugin?: boolean; site?: string } = {}) {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, target: options.site ?? SITE };
  const connection = await storeConnection(vault, blob);
  const posts: Post[] = [];
  const gone = new Set<string>();
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== SITE) return undefined;
    if (call.headers.get("authorization") !== BASIC) return { status: 401, json: {} };
    const path = call.url.pathname;
    if (call.method === "GET" && path === "/wp-json/") return { json: { name: "Owner blog" } };
    if (call.method === "GET" && path === "/wp-json/wp/v2/users/me")
      return { json: { name: "Ed" } };
    if (call.method === "GET" && path === "/wp-json/wp/v2/posts") {
      const slug = call.url.searchParams.get("slug");
      return { json: posts.filter((post) => post.slug === slug && !gone.has(String(post.id))) };
    }
    if (call.method === "POST" && path === "/wp-json/wp/v2/posts") {
      const body = call.json as Record<string, string>;
      const post: Post = {
        id: posts.length + 1,
        slug: body.slug ?? "",
        status: body.status ?? "draft",
        link: `${SITE}/${body.slug}/`,
        meta: {},
      };
      posts.push(post);
      return { status: 201, json: post };
    }
    const patch = /^\/wp-json\/wp\/v2\/posts\/(\d+)$/.exec(path);
    if (call.method === "PATCH" && patch) {
      const post = posts.find((entry) => entry.id === Number(patch[1]));
      if (!post || gone.has(String(post.id))) {
        return { status: 404, json: { code: "rest_post_invalid_id", data: { status: 404 } } };
      }
      const body = call.json as { meta?: Record<string, unknown>; status?: string };
      if (body.meta) {
        if (!options.plugin) return { status: 400, json: { code: "rest_invalid_param" } };
        Object.assign(post.meta, body.meta);
      }
      if (body.status) post.status = body.status;
      return { json: post };
    }
    return undefined;
  });
  const { safeFetch, pages } = createStubSafeFetch();
  const publisher = createWordPressCmsPublisher({ vault, safeFetch, fetch: stub.fetch });
  return {
    publisher,
    connection,
    secret: PASSWORD,
    stub,
    pages,
    posts,
    writes: () => stub.calls.filter((c) => c.method === "POST").length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    isLive: (remoteId: string) =>
      posts.some((post) => String(post.id) === remoteId && post.status === "publish"),
  };
}

cmsPublisherConformance("wordpress", () => make({ plugin: true }));

describe("wordpress-cms", () => {
  const article = { title: "Hello", slug: "hello", body: "<p>Hi</p>", summary: "Short" };
  it("lists the site as the one destination, by its name", async () => {
    const target = await make();
    expect(await target.publisher.destinations(target.connection)).toEqual([
      { id: WORDPRESS_SITE_DESTINATION, name: "Owner blog", fields: expect.any(Array) },
    ]);
    expect(await target.publisher.label(target.connection)).toBe("Ed");
  });
  it("creates a scheduled post with date_gmt and the article's fields", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article,
      mapping: {},
      status: { at: new Date("2027-01-01T10:00:00.000Z") },
      idempotencyKey: "s",
    });
    const create = target.stub.calls.find((c) => c.method === "POST");
    expect(create?.json).toEqual({
      title: "Hello",
      slug: "hello",
      content: "<p>Hi</p>",
      excerpt: "Short",
      status: "future",
      date_gmt: "2027-01-01T10:00:00",
    });
    expect(receipt).toEqual({ remoteId: "1", url: `${SITE}/hello/`, status: "future" });
    const lookup = target.stub.calls.find((c) => c.url.pathname === "/wp-json/wp/v2/posts");
    expect(lookup?.url.searchParams.get("status")).toBe("publish,future,draft,pending,private");
  });
  it("sends the title and excerpt as escaped HTML, so a tag in them never runs", async () => {
    const target = await make();
    const hostile = {
      title: `Tips & <script>alert("x")</script> [embed]`,
      slug: "tips",
      body: "<p>Hi</p>",
      summary: "<img src=x onerror=alert(1)>",
    };
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article: hostile,
      mapping: {},
      status: "publish",
      idempotencyKey: "e",
    });
    await target.publisher.update({
      connection: target.connection,
      destination: "site",
      remoteId,
      article: hostile,
      mapping: {},
    });
    const sent = target.stub.calls
      .filter((c) => c.method === "POST" || c.method === "PATCH")
      .map((c) => c.json as Record<string, string>);
    expect(sent).toHaveLength(2);
    for (const body of sent) {
      expect(body.title).toBe(
        "Tips &amp; &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#91;embed&#93;",
      );
      expect(body.excerpt).toBe("&lt;img src=x onerror=alert(1)&gt;");
      expect(body.content).toBe("<p>Hi</p>");
    }
  });
  it("applies SEO meta through the companion plugin, else says manual", async () => {
    const withPlugin = await make({ plugin: true });
    const { remoteId } = await withPlugin.publisher.publish({
      connection: withPlugin.connection,
      destination: "site",
      article,
      mapping: {},
      status: "draft",
      idempotencyKey: "m",
    });
    const meta = { title: "SEO title", description: "SEO description" };
    expect(
      await withPlugin.publisher.updateMeta?.({
        connection: withPlugin.connection,
        destination: "site",
        remoteId,
        meta,
      }),
    ).toBe("applied");
    expect(withPlugin.posts[0]?.meta).toEqual({
      _yoast_wpseo_title: "SEO title",
      rank_math_title: "SEO title",
      _yoast_wpseo_metadesc: "SEO description",
      rank_math_description: "SEO description",
    });
    const without = await make();
    const second = await without.publisher.publish({
      connection: without.connection,
      destination: "site",
      article,
      mapping: {},
      status: "draft",
      idempotencyKey: "m",
    });
    expect(
      await without.publisher.updateMeta?.({
        connection: without.connection,
        destination: "site",
        remoteId: second.remoteId,
        meta,
      }),
    ).toBe("manual");
  });
  it("unpublishes by patching the post to draft, and checks WordPress did", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: "site",
      article,
      mapping: {},
      status: "publish",
      idempotencyKey: "live",
    });
    await target.publisher.unpublish({
      connection: target.connection,
      destination: "site",
      remoteId,
    });
    const patch = target.stub.calls.at(-1);
    expect(patch?.method).toBe("PATCH");
    expect(patch?.url.href).toBe(`${SITE}/wp-json/wp/v2/posts/${remoteId}`);
    expect(patch?.json).toEqual({ status: "draft" });
    expect(patch?.headers.get("authorization")).toBe(BASIC);
    expect(target.posts[0]?.status).toBe("draft");
    // A site that answers but keeps the post live has not taken it down.
    const stubborn = createStubFetch(() => ({ json: { id: 1, status: "publish" } }));
    const vault = createMemoryVault();
    const connection = await storeConnection(vault, { accessToken: SECRET, target: SITE });
    const kept = createWordPressCmsPublisher({
      vault,
      safeFetch: createStubSafeFetch().safeFetch,
      fetch: stubborn.fetch,
    });
    await expectFailure(
      kept.unpublish({ connection, destination: "site", remoteId: "1" }),
      "provider",
      PASSWORD,
    );
    // 410 Gone counts as done too.
    const trashed = createStubFetch(() => ({
      status: 410,
      json: { code: "rest_already_trashed" },
    }));
    await createWordPressCmsPublisher({
      vault,
      safeFetch: createStubSafeFetch().safeFetch,
      fetch: trashed.fetch,
    }).unpublish({ connection, destination: "site", remoteId: "1" });
    // A 404 that isn't WordPress saying the post is gone (a proxy's page, a missing route) is
    // no take down: the post may still be live.
    for (const reply of [
      { status: 404, text: "<html><body>Not Found</body></html>" },
      { status: 404, json: { code: "rest_no_route", data: { status: 404 } } },
      { status: 410, text: "" },
    ]) {
      const foreign = createStubFetch(() => reply);
      await expectFailure(
        createWordPressCmsPublisher({
          vault,
          safeFetch: createStubSafeFetch().safeFetch,
          fetch: foreign.fetch,
        }).unpublish({ connection, destination: "site", remoteId: "1" }),
        "provider",
        PASSWORD,
      );
    }
  });
  it("refuses a site that is not https, a destination that is not the site, or an odd post id", async () => {
    const plain = await make({ site: "http://blog.example.com" });
    await expectFailure(plain.publisher.destinations(plain.connection), "auth", PASSWORD);
    expect(plain.stub.calls).toHaveLength(0);
    const target = await make();
    await expectFailure(
      target.publisher.update({
        connection: target.connection,
        destination: "site",
        remoteId: "1/revisions",
        article,
        mapping: {},
      }),
      "provider",
      PASSWORD,
    );
    expect(target.stub.calls).toHaveLength(0);
    await expectFailure(
      target.publisher.unpublish({
        connection: target.connection,
        destination: "site",
        remoteId: "1?status=publish",
      }),
      "provider",
      PASSWORD,
    );
    expect(target.stub.calls).toHaveLength(0);
    await expectFailure(
      target.publisher.publish({
        connection: target.connection,
        destination: "other",
        article,
        mapping: {},
        status: "draft",
        idempotencyKey: "x",
      }),
      "provider",
      PASSWORD,
    );
  });
});
