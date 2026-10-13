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
import { createWordPressComCmsPublisher } from "./wordpress-com-cms.js";

const SECRET = "wpcom-oauth-token-xyz";
const SITE_ID = 123456;
const API = "https://public-api.wordpress.com";

interface Post {
  ID: number;
  slug: string;
  status: string;
  URL: string;
}

async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET };
  const connection = await storeConnection(vault, blob);
  const posts: Post[] = [];
  const gone = new Set<string>();
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== API) return undefined;
    const path = call.url.pathname;
    if (call.method === "GET" && path === "/rest/v1.1/me/sites") {
      return {
        json: { sites: [{ ID: SITE_ID, name: "Owner site", URL: "https://owner.wordpress.com" }] },
      };
    }
    if (call.method === "GET" && path === "/rest/v1.1/me")
      return { json: { display_name: "Owner" } };
    const bySlug = new RegExp(`^/rest/v1.1/sites/${SITE_ID}/posts/slug:(.+)$`).exec(path);
    if (call.method === "GET" && bySlug) {
      const post = posts.find((entry) => entry.slug === decodeURIComponent(bySlug[1] ?? ""));
      if (!post || gone.has(String(post.ID)))
        return { status: 404, json: { error: "unknown_post" } };
      return { json: post };
    }
    if (call.method === "POST" && path === `/rest/v1.1/sites/${SITE_ID}/posts/new`) {
      const body = call.json as Record<string, string>;
      const post: Post = {
        ID: 100 + posts.length,
        slug: body.slug ?? "",
        status: body.status ?? "draft",
        URL: `https://owner.wordpress.com/${body.slug}/`,
      };
      posts.push(post);
      return { json: post };
    }
    const edit = new RegExp(`^/rest/v1.1/sites/${SITE_ID}/posts/(\\d+)$`).exec(path);
    if (call.method === "POST" && edit) {
      const post = posts.find((entry) => entry.ID === Number(edit[1]));
      if (!post || gone.has(String(post.ID))) {
        return { status: 404, json: { error: "unknown_post", message: "Unknown post" } };
      }
      const status = (call.json as { status?: string } | null)?.status;
      if (status) post.status = status;
      return { json: post };
    }
    return undefined;
  });
  const { safeFetch, pages } = createStubSafeFetch();
  const publisher = createWordPressComCmsPublisher({ vault, safeFetch, fetch: stub.fetch });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    pages,
    posts,
    writes: () =>
      stub.calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/new")).length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    isLive: (remoteId: string) =>
      posts.some((post) => String(post.ID) === remoteId && post.status === "publish"),
  };
}

cmsPublisherConformance("wordpress_com", make);

describe("wordpress-com-cms", () => {
  it("lists each site by id and name and posts into it", async () => {
    const target = await make();
    const destinations = await target.publisher.destinations(target.connection);
    expect(destinations[0]).toMatchObject({ id: String(SITE_ID), name: "Owner site" });
    const receipt = await target.publisher.publish({
      connection: target.connection,
      destination: String(SITE_ID),
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    expect(receipt).toEqual({
      remoteId: "100",
      url: "https://owner.wordpress.com/hi/",
      status: "publish",
    });
    const create = target.stub.calls.find((c) => c.url.pathname.endsWith("/posts/new"));
    expect(create?.json).toEqual({
      title: "Hi",
      slug: "hi",
      content: "<p>x</p>",
      status: "publish",
    });
    expect(create?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(await target.publisher.label(target.connection)).toBe("Owner");
    await target.publisher.update({
      connection: target.connection,
      destination: String(SITE_ID),
      remoteId: "100",
      article: { title: "A <b>bold</b> & [gallery] claim", slug: "hi", body: "<p>x</p>" },
      mapping: {},
    });
    const edit = target.stub.calls.find((c) => c.url.pathname.endsWith("/posts/100"));
    expect((edit?.json as { title?: string } | undefined)?.title).toBe(
      "A &lt;b&gt;bold&lt;/b&gt; &amp; &#91;gallery&#93; claim",
    );
    expect(
      await target.publisher.updateMeta?.({
        connection: target.connection,
        destination: String(SITE_ID),
        remoteId: "100",
        meta: { title: "t" },
      }),
    ).toBe("manual");
  });
  it("unpublishes by editing the post to draft on its site", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: String(SITE_ID),
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    await target.publisher.unpublish({
      connection: target.connection,
      destination: String(SITE_ID),
      remoteId,
    });
    const edit = target.stub.calls.at(-1);
    expect(edit?.method).toBe("POST");
    expect(edit?.url.href).toBe(`${API}/rest/v1.1/sites/${SITE_ID}/posts/${remoteId}`);
    expect(edit?.json).toEqual({ status: "draft" });
    expect(edit?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(target.posts[0]?.status).toBe("draft");
    await expectFailure(
      target.publisher.unpublish({
        connection: target.connection,
        destination: String(SITE_ID),
        remoteId: "100/delete",
      }),
      "provider",
      SECRET,
    );
    await expectFailure(
      target.publisher.unpublish({
        connection: target.connection,
        destination: "../me",
        remoteId,
      }),
      "provider",
      SECRET,
    );
    expect(target.stub.calls.at(-1)).toBe(edit);
    // Only the API's own `unknown_post` counts as gone; any other 404 may leave it live.
    const vault = createMemoryVault();
    const connection = await storeConnection(vault, { accessToken: SECRET });
    const answer = (reply: { status: number; json?: unknown; text?: string }) =>
      createWordPressComCmsPublisher({
        vault,
        safeFetch: createStubSafeFetch().safeFetch,
        fetch: createStubFetch(() => reply).fetch,
      }).unpublish({ connection, destination: String(SITE_ID), remoteId: "100" });
    await answer({ status: 404, json: { error: "unknown_post", message: "Unknown post" } });
    for (const reply of [
      { status: 404, text: "<html>Not Found</html>" },
      { status: 404, json: { error: "unknown_blog", message: "Unknown blog" } },
    ]) {
      await expectFailure(answer(reply), "provider", SECRET);
    }
  });
  it("sends the title and excerpt as escaped HTML, so a tag in them never runs", async () => {
    const target = await make();
    const hostile = {
      title: `Tips & <script>alert("x")</script> [embed]`,
      slug: "tips",
      body: "<p>Hi</p>",
      summary: "<img src=x onerror=alert(1)> [gallery]",
    };
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: String(SITE_ID),
      article: hostile,
      mapping: {},
      status: "publish",
      idempotencyKey: "e",
    });
    await target.publisher.update({
      connection: target.connection,
      destination: String(SITE_ID),
      remoteId,
      article: hostile,
      mapping: {},
    });
    const sent = target.stub.calls
      .filter((c) => c.method === "POST")
      .map((c) => c.json as Record<string, string>);
    expect(sent).toHaveLength(2);
    for (const body of sent) {
      expect(body.title).toBe(
        "Tips &amp; &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#91;embed&#93;",
      );
      expect(body.excerpt).toBe("&lt;img src=x onerror=alert(1)&gt; &#91;gallery&#93;");
      expect(body.content).toBe("<p>Hi</p>");
    }
  });
});
