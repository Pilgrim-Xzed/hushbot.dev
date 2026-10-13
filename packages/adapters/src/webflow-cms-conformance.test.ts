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
import { createWebflowCmsPublisher, WEBFLOW_DEFAULT_MAPPING } from "./webflow-cms.js";

const SECRET = "webflow-site-token-0001";
const SITE = "a1b2c3";
const COLLECTION = "c0ffee";
const API = "https://api.webflow.com";

interface Item {
  id: string;
  isDraft: boolean;
  fieldData: Record<string, unknown>;
}

async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET };
  const connection = await storeConnection(vault, blob);
  const items: Item[] = [];
  const published: string[] = [];
  const gone = new Set<string>();
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== API) return undefined;
    const path = call.url.pathname;
    if (call.method === "GET" && path === "/v2/sites") {
      return { json: { sites: [{ id: SITE, displayName: "Owner site" }] } };
    }
    if (call.method === "GET" && path === `/v2/sites/${SITE}/collections`) {
      return {
        json: { collections: [{ id: COLLECTION, displayName: "Blog posts", slug: "posts" }] },
      };
    }
    if (call.method === "GET" && path === `/v2/collections/${COLLECTION}`) {
      return {
        json: {
          id: COLLECTION,
          fields: [
            { slug: "name", type: "PlainText", isRequired: true },
            { slug: "slug", type: "PlainText", isRequired: true },
            { slug: "post-body", type: "RichText" },
            { slug: "post-summary", type: "PlainText" },
            { slug: "main-image", type: "Image" },
          ],
        },
      };
    }
    if (call.method === "GET" && path === `/v2/collections/${COLLECTION}/items`) {
      const slug = call.url.searchParams.get("slug");
      return {
        json: {
          items: items.filter((item) => item.fieldData.slug === slug && !gone.has(item.id)),
        },
      };
    }
    if (call.method === "POST" && path === `/v2/collections/${COLLECTION}/items`) {
      const body = call.json as { isDraft: boolean; fieldData: Record<string, unknown> };
      const item: Item = {
        id: `1${items.length}abc`,
        isDraft: body.isDraft,
        fieldData: body.fieldData,
      };
      items.push(item);
      return { status: 202, json: item };
    }
    if (call.method === "POST" && path === `/v2/collections/${COLLECTION}/items/publish`) {
      published.push(...(call.json as { itemIds: string[] }).itemIds);
      return { status: 202, json: { publishedItemIds: published } };
    }
    const live = new RegExp(`^/v2/collections/${COLLECTION}/items/([a-f0-9]+)/live$`).exec(path);
    if (call.method === "DELETE" && live) {
      const item = items.find((entry) => entry.id === live[1]);
      const at = published.indexOf(live[1] ?? "");
      if (!item || gone.has(item.id) || at < 0) {
        return {
          status: 404,
          json: { code: "resource_not_found", message: "Requested resource not found" },
        };
      }
      // Webflow takes the item off the live site and marks it a draft; 204, no body.
      published.splice(at, 1);
      item.isDraft = true;
      return { status: 204 };
    }
    const edit = new RegExp(`^/v2/collections/${COLLECTION}/items/([a-f0-9]+)$`).exec(path);
    if (call.method === "PATCH" && edit) {
      const item = items.find((entry) => entry.id === edit[1]);
      if (!item) return { status: 404, json: {} };
      Object.assign(
        item.fieldData,
        (call.json as { fieldData: Record<string, unknown> }).fieldData,
      );
      return { json: item };
    }
    return undefined;
  });
  const { safeFetch, pages } = createStubSafeFetch();
  const publisher = createWebflowCmsPublisher({ vault, safeFetch, fetch: stub.fetch });
  return {
    publisher,
    connection,
    vault,
    secret: SECRET,
    stub,
    pages,
    items,
    published,
    writes: () =>
      stub.calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/items")).length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    isLive: (remoteId: string) => published.includes(remoteId),
  };
}

cmsPublisherConformance("webflow", make);

describe("webflow-cms", () => {
  it("lists every collection with its fields, named by site and collection", async () => {
    const target = await make();
    expect(await target.publisher.destinations(target.connection)).toEqual([
      {
        id: COLLECTION,
        name: "Owner site / Blog posts",
        fields: [
          { id: "name", type: "PlainText" },
          { id: "slug", type: "PlainText" },
          { id: "post-body", type: "RichText" },
          { id: "post-summary", type: "PlainText" },
          { id: "main-image", type: "Image" },
        ],
      },
    ]);
    expect(await target.publisher.label(target.connection)).toBe("Owner site");
  });
  it("maps the article onto the collection's fields and publishes live when asked", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      destination: COLLECTION,
      article: {
        title: "Hi",
        slug: "hi",
        body: "<p>x</p>",
        summary: "s",
        imageUrl: "https://img.example.com/a.png",
      },
      mapping: { body: "content" },
      status: "publish",
      idempotencyKey: "k",
    });
    expect(target.items[0]).toEqual({
      id: "10abc",
      isDraft: false,
      fieldData: {
        [WEBFLOW_DEFAULT_MAPPING.title]: "Hi",
        slug: "hi",
        content: "<p>x</p>",
        [WEBFLOW_DEFAULT_MAPPING.summary]: "s",
        [WEBFLOW_DEFAULT_MAPPING.image]: { url: "https://img.example.com/a.png" },
      },
    });
    expect(target.published).toEqual(["10abc"]);
    expect(receipt).toEqual({ remoteId: "10abc", url: null, status: "publish" });
  });
  it("unpublishes an item from the live site with one DELETE", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      destination: COLLECTION,
      article: { title: "Hi", slug: "hi", body: "<p>x</p>" },
      mapping: {},
      status: "publish",
      idempotencyKey: "k",
    });
    await target.publisher.unpublish({
      connection: target.connection,
      destination: COLLECTION,
      remoteId,
    });
    const remove = target.stub.calls.at(-1);
    expect(remove?.method).toBe("DELETE");
    expect(remove?.url.href).toBe(`${API}/v2/collections/${COLLECTION}/items/${remoteId}/live`);
    expect(remove?.body).toBeNull();
    expect(remove?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(target.published).toEqual([]);
    expect(target.items[0]?.isDraft).toBe(true);
    await expectFailure(
      target.publisher.unpublish({
        connection: target.connection,
        destination: COLLECTION,
        remoteId: "10abc/live",
      }),
      "provider",
      SECRET,
    );
    expect(target.stub.calls.at(-1)).toBe(remove);
    // Only Webflow's own `resource_not_found` counts as gone; any other 404 may leave it live.
    const answer = (reply: { status: number; json?: unknown; text?: string }) =>
      createWebflowCmsPublisher({
        vault: target.vault,
        safeFetch: createStubSafeFetch().safeFetch,
        fetch: createStubFetch(() => reply).fetch,
      }).unpublish({ connection: target.connection, destination: COLLECTION, remoteId });
    await answer({
      status: 404,
      json: { code: "resource_not_found", message: "Requested resource not found" },
    });
    for (const reply of [
      { status: 404, text: "<html>Not Found</html>" },
      { status: 404, json: { code: "route_not_found" } },
    ]) {
      await expectFailure(answer(reply), "provider", SECRET);
    }
  });
  it("keeps a dated publish a draft, since Webflow cannot schedule", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      destination: COLLECTION,
      article: { title: "Later", slug: "later", body: "<p>x</p>" },
      mapping: {},
      status: { at: new Date("2027-01-01T00:00:00.000Z") },
      idempotencyKey: "later",
    });
    expect(receipt.status).toBe("draft");
    expect(target.items[0]?.isDraft).toBe(true);
    expect(target.published).toEqual([]);
  });
});
