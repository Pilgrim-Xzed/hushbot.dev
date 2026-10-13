import { DeliveryError } from "@hush/core";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createStubSafeFetch } from "./publisher-conformance.js";
import {
  containsUrl,
  createReceipts,
  deliveryFailureForStatus,
  expectOk,
  PROVIDER_BODY_MAX_BYTES,
  parseJson,
  providerFetch,
  providerJson,
  siteOrigin,
  verifyPublishedUrl,
} from "./publisher-http.js";

const SECRET = "token-9f8e7d";

/** A fetch that answers one prepared response, or throws, and records what it was asked. */
function fetchOnce(reply: Response | Error): { fetch: typeof fetch; init: () => RequestInit } {
  let recorded: RequestInit = {};
  return {
    fetch: async (_input, init) => {
      recorded = init ?? {};
      if (reply instanceof Error) throw reply;
      return reply;
    },
    init: () => recorded,
  };
}

async function failure(work: Promise<unknown>): Promise<DeliveryError> {
  const thrown = await work.then(
    () => null,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(DeliveryError);
  return thrown as DeliveryError;
}

describe("providerFetch", () => {
  it("sends JSON with a timeout, no redirects, and the headers given", async () => {
    const stub = fetchOnce(new Response("{}", { status: 200 }));
    const response = await providerFetch(stub.fetch, {
      method: "POST",
      url: "https://api.example.com/x",
      headers: { Authorization: `Bearer ${SECRET}` },
      body: { a: 1 },
    });
    expect(response.status).toBe(200);
    const init = stub.init();
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"a":1}');
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
  });
  it("sends no content type without a body", async () => {
    const stub = fetchOnce(new Response(null, { status: 204 }));
    await providerFetch(stub.fetch, { method: "GET", url: "https://api.example.com", headers: {} });
    expect(new Headers(stub.init().headers).has("content-type")).toBe(false);
  });
  it("is network when the provider cannot be reached", async () => {
    const stub = fetchOnce(new TypeError(`fetch failed ${SECRET}`));
    const error = await failure(
      providerFetch(stub.fetch, { method: "GET", url: "https://api.example.com", headers: {} }),
    );
    expect(error.reason).toBe("network");
    expect(error.message).not.toContain(SECRET);
  });
  it("is network when the body stream dies mid-way", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        controller.error(new Error(`reset ${SECRET}`));
      },
    });
    const stub = fetchOnce(new Response(body, { status: 200 }));
    const error = await failure(
      providerFetch(stub.fetch, { method: "GET", url: "https://api.example.com", headers: {} }),
    );
    expect(error.reason).toBe("network");
    expect(error.message).not.toContain(SECRET);
  });
  it("is provider when the body runs past the cap", async () => {
    const chunk = new Uint8Array(PROVIDER_BODY_MAX_BYTES / 2 + 1);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const stub = fetchOnce(new Response(body, { status: 200 }));
    const error = await failure(
      providerFetch(stub.fetch, { method: "GET", url: "https://api.example.com", headers: {} }),
    );
    expect(error.reason).toBe("provider");
  });
});

describe("status and body mapping", () => {
  it("maps statuses to the fixed reasons", () => {
    expect(deliveryFailureForStatus(200)).toBeNull();
    expect(deliveryFailureForStatus(204)).toBeNull();
    expect(deliveryFailureForStatus(401)).toBe("auth");
    expect(deliveryFailureForStatus(403)).toBe("auth");
    expect(deliveryFailureForStatus(403, new Headers({ "x-ratelimit-remaining": "0" }))).toBe(
      "rate_limit",
    );
    expect(deliveryFailureForStatus(429)).toBe("rate_limit");
    expect(deliveryFailureForStatus(404)).toBe("provider");
    expect(deliveryFailureForStatus(500)).toBe("provider");
    expect(deliveryFailureForStatus(302)).toBe("provider");
  });
  it("expectOk throws the status's reason and passes a 2xx through", () => {
    const ok = { status: 201, headers: new Headers(), text: "" };
    expect(expectOk(ok)).toBe(ok);
    expect(() => expectOk({ status: 401, headers: new Headers(), text: SECRET })).toThrow(
      expect.objectContaining({ reason: "auth", message: "Delivery failed: auth" }),
    );
  });
  it("parses JSON against a schema and never echoes a refused body", () => {
    const schema = z.object({ id: z.string() });
    expect(parseJson(schema, '{"id":"1"}')).toEqual({ id: "1" });
    expect(parseJson(z.object({}), "   ")).toEqual({});
    for (const text of ["not json", `{"id":1,"leak":"${SECRET}"}`, `"${SECRET}"`]) {
      const error = (() => {
        try {
          parseJson(schema, text);
        } catch (thrown) {
          return thrown as DeliveryError;
        }
        return null;
      })();
      expect(error?.reason).toBe("provider");
      expect(error?.message).not.toContain(SECRET);
    }
  });
  it("providerJson combines the three", async () => {
    const schema = z.object({ id: z.string() });
    const ok = fetchOnce(new Response('{"id":"7"}'));
    expect(
      await providerJson(
        ok.fetch,
        { method: "GET", url: "https://a.example", headers: {} },
        schema,
      ),
    ).toEqual({ id: "7" });
    const denied = fetchOnce(new Response(SECRET, { status: 429 }));
    const error = await failure(
      providerJson(denied.fetch, { method: "GET", url: "https://a.example", headers: {} }, schema),
    );
    expect(error.reason).toBe("rate_limit");
  });
});

describe("receipts", () => {
  it("remembers the newest keys up to the cap, latest write wins", () => {
    const receipts = createReceipts<number>(2);
    receipts.set("a", 1);
    receipts.set("b", 2);
    receipts.set("a", 3);
    receipts.set("c", 4);
    expect(receipts.get("b")).toBeUndefined();
    expect(receipts.get("a")).toBe(3);
    expect(receipts.get("c")).toBe(4);
  });
});

describe("siteOrigin", () => {
  it("accepts an allowed https site without its trailing slash and refuses the rest", () => {
    expect(siteOrigin({ accessToken: "t", target: "https://blog.example.com/" })).toBe(
      "https://blog.example.com",
    );
    expect(siteOrigin({ accessToken: "t", target: "https://blog.example.com/wp/" })).toBe(
      "https://blog.example.com/wp",
    );
    for (const target of [undefined, "http://blog.example.com", "https://localhost", "nope"]) {
      expect(() => siteOrigin({ accessToken: "t", ...(target ? { target } : {}) })).toThrow(
        expect.objectContaining({ reason: "auth" }),
      );
    }
  });
});

describe("verifyPublishedUrl", () => {
  const url = "https://blog.example.com/post";
  it("reads the title as one clean line, decoding entities and surviving bad ones", async () => {
    const { safeFetch, pages } = createStubSafeFetch();
    pages.set(url, {
      status: 200,
      text: "<html><head><title>\n  Hush &amp; &lt;quiet&gt; &#8212; &#x2014;\n &#99999999999; &bogus; </title>",
    });
    expect(await verifyPublishedUrl(safeFetch, url)).toEqual({
      state: "live",
      title: "Hush & <quiet> — — &#99999999999; &bogus;",
    });
    pages.set(url, { status: 200, text: "<p>no title</p>" });
    expect(await verifyPublishedUrl(safeFetch, url)).toEqual({ state: "live" });
    pages.set(url, { status: 200, text: `<title>${"x".repeat(300)}</title>` });
    expect((await verifyPublishedUrl(safeFetch, url)).title).toHaveLength(200);
  });
  it("is missing on 404 and 410, unknown otherwise", async () => {
    const { safeFetch, pages } = createStubSafeFetch();
    for (const status of [404, 410]) {
      pages.set(url, { status, text: "" });
      expect((await verifyPublishedUrl(safeFetch, url)).state).toBe("missing");
    }
    for (const status of [301, 403, 500]) {
      pages.set(url, { status, text: "" });
      expect((await verifyPublishedUrl(safeFetch, url)).state).toBe("unknown");
    }
    pages.delete(url);
    expect((await verifyPublishedUrl(safeFetch, url)).state).toBe("unknown");
    expect((await verifyPublishedUrl(safeFetch, "http://127.0.0.1/x")).state).toBe("unknown");
  });
});

describe("containsUrl", () => {
  it("spots a link", () => {
    expect(containsUrl("Read https://example.com/post")).toBe(true);
    expect(containsUrl("HTTP://EXAMPLE.COM")).toBe(true);
    expect(containsUrl("No link here, example.com")).toBe(false);
  });
});
