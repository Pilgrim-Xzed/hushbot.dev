import { createMemoryVault, PartialPublishError, partialPublishOf } from "@hush/core";
import { describe, expect, it } from "vitest";
import type { StubFetch } from "./publisher-conformance.js";
import {
  createStubFetch,
  expectFailure,
  socialPublisherConformance,
  storeConnection,
  stubSimulation,
} from "./publisher-conformance.js";
import { createXSocialPublisher, X_LINK_POST_CENTS, X_POST_CENTS } from "./x-social.js";

const SECRET = "x-user-token-0123456789";
const now = () => new Date("2026-01-02T00:00:00.000Z");

interface Tweet {
  text: string;
  replyTo: string | null;
}

const NOT_FOUND = {
  errors: [
    { type: "https://api.twitter.com/2/problems/resource-not-found", title: "Not Found Error" },
  ],
};

/**
 * A tiny X: tweets get rising ids, lookups and deletes answer the v2 shapes
 * (a delete says `{ data: { deleted: true } }`), removed ones say not found.
 */
async function make() {
  const vault = createMemoryVault();
  const blob = { accessToken: SECRET, refreshToken: "r" };
  const connection = await storeConnection(vault, blob);
  const tweets = new Map<string, Tweet>();
  const gone = new Set<string>();
  let nextId = 1700000000000000001n;
  const stub: StubFetch = createStubFetch((call) => {
    if (call.url.origin !== "https://api.x.com") return undefined;
    if (call.method === "POST" && call.url.pathname === "/2/tweets") {
      const body = call.json as { text: string; reply?: { in_reply_to_tweet_id: string } };
      const id = String(nextId++);
      tweets.set(id, { text: body.text, replyTo: body.reply?.in_reply_to_tweet_id ?? null });
      return { status: 201, json: { data: { id, text: body.text } } };
    }
    const lookup = /^\/2\/tweets\/(\d+)$/.exec(call.url.pathname);
    if (call.method === "DELETE" && lookup) {
      const id = lookup[1] ?? "";
      if (!tweets.has(id) || gone.has(id)) return { status: 404, json: NOT_FOUND };
      gone.add(id);
      return { json: { data: { deleted: true } } };
    }
    if (call.method === "GET" && lookup) {
      const id = lookup[1] ?? "";
      const tweet = tweets.get(id);
      if (!tweet || gone.has(id)) return { json: NOT_FOUND };
      const metrics = call.url.searchParams.get("tweet.fields") === "public_metrics";
      return {
        json: {
          data: {
            id,
            text: tweet.text,
            ...(metrics
              ? {
                  public_metrics: {
                    impression_count: 120,
                    like_count: 3,
                    retweet_count: 1,
                    reply_count: 2,
                    quote_count: 0,
                    bookmark_count: 1,
                  },
                }
              : {}),
          },
        },
      };
    }
    if (call.method === "GET" && call.url.pathname === "/2/users/me") {
      return { json: { data: { id: "1", username: "owner" } } };
    }
    return undefined;
  });
  const publisher = createXSocialPublisher({ vault, fetch: stub.fetch, now });
  return {
    publisher,
    connection,
    secret: SECRET,
    stub,
    tweets,
    writes: () =>
      stub.calls.filter((c) => c.method === "POST" && c.url.pathname === "/2/tweets").length,
    simulate: stubSimulation(stub, gone),
    refresh: () => storeConnection(vault, blob),
    remoteIdPattern: /^\d{1,30}$/,
    gone,
  };
}

/** The same X, with the n-th POST (1-based) answered 500. */
async function flakyOn(n: number) {
  const target = await make();
  let posts = 0;
  const flaky: typeof fetch = async (input, init) => {
    if (init?.method === "POST") {
      posts += 1;
      if (posts === n) return new Response("{}", { status: 500 });
    }
    return target.stub.fetch(input, init);
  };
  const vault = createMemoryVault();
  const connection = await storeConnection(vault, { accessToken: SECRET, refreshToken: "r" });
  const threaded = createXSocialPublisher({ vault, fetch: flaky, now });
  return { target, threaded, connection, posts: () => posts };
}

socialPublisherConformance("x", make);

describe("x-social", () => {
  it("posts a thread as replies and returns the head with every reply id", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      text: "One",
      parts: ["Two", "Three"],
      idempotencyKey: "thread",
    });
    const posted = [...target.tweets.entries()];
    expect(posted.map(([, t]) => t.text)).toEqual(["One", "Two", "Three"]);
    expect(posted[0]?.[0]).toBe(receipt.remoteId);
    expect(posted[1]?.[1].replyTo).toBe(posted[0]?.[0]);
    expect(posted[2]?.[1].replyTo).toBe(posted[1]?.[0]);
    expect(receipt).toEqual({
      remoteId: posted[0]?.[0],
      at: now(),
      parts: [posted[1]?.[0], posted[2]?.[0]],
    });
    expect(target.stub.calls[0]?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(target.stub.calls[0]?.headers.get("content-type")).toBe("application/json");
  });
  it("leaves parts off a single post's receipt, as core expects", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      text: "Solo",
      idempotencyKey: "solo",
    });
    expect(receipt).toEqual({ remoteId: [...target.tweets.keys()][0], at: now() });
  });
  it("keeps the head as the receipt when a later part fails, and never posts it again", async () => {
    // The second post of the thread is refused; the head is already live.
    const { target, threaded, connection, posts } = await flakyOn(2);
    const input = { connection, text: "One", parts: ["Two", "Three"], idempotencyKey: "thread" };
    const failure = await threaded.publish(input).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PartialPublishError);
    const head = [...target.tweets.keys()][0];
    expect(failure).toMatchObject({ remoteId: head, at: now(), parts: [], reason: "provider" });
    expect((failure as Error).message).toBe("Part of a thread failed");
    expect((failure as Error).message).not.toContain(SECRET);
    expect([...target.tweets.values()].map((tweet) => tweet.text)).toEqual(["One"]);
    // The same key again reports the same partial thread and posts nothing: never a whole
    // thread's receipt, which would charge every part and offer no take down.
    const again = await threaded.publish(input).catch((error: unknown) => error);
    expect(again).toBeInstanceOf(PartialPublishError);
    expect(partialPublishOf(again)).toEqual({ remoteId: head, at: now(), parts: [] });
    expect(posts()).toBe(2);
    expect([...target.tweets.values()]).toHaveLength(1);
  });
  it("carries the replies already sent when a later part fails, on every retry", async () => {
    const { target, threaded, connection, posts } = await flakyOn(3);
    const input = { connection, text: "One", parts: ["Two", "Three"], idempotencyKey: "thread" };
    const failure = await threaded.publish(input).catch((error: unknown) => error);
    const [head, second] = [...target.tweets.keys()];
    expect(failure).toBeInstanceOf(PartialPublishError);
    expect(partialPublishOf(failure)).toEqual({ remoteId: head, at: now(), parts: [second] });
    const again = await threaded.publish(input).catch((error: unknown) => error);
    expect(partialPublishOf(again)).toEqual({ remoteId: head, at: now(), parts: [second] });
    expect(posts()).toBe(3);
    expect([...target.tweets.values()].map((tweet) => tweet.text)).toEqual(["One", "Two"]);
    // Another key is another delivery: it posts afresh.
    const fresh = await threaded.publish({ ...input, idempotencyKey: "other" });
    expect(fresh.parts).toHaveLength(2);
  });
  it("prices a post at 1.5 cents, 20 with a link, per part", () => {
    const { publisher } = { publisher: createXSocialPublisher({ vault: createMemoryVault() }) };
    expect(publisher.estimateCents({ text: "Hi" })).toBe(X_POST_CENTS);
    expect(publisher.estimateCents({ text: "See https://example.com" })).toBe(X_LINK_POST_CENTS);
    expect(publisher.estimateCents({ text: "Hi", parts: ["More", "https://a.example"] })).toBe(
      X_POST_CENTS * 2 + X_LINK_POST_CENTS,
    );
  });
  it("reads a 403 as the provider refusing, not a bad token", async () => {
    const target = await make();
    target.stub.failNext(403);
    await expectFailure(
      target.publisher.publish({ connection: target.connection, text: "Dup", idempotencyKey: "d" }),
      "provider",
      SECRET,
    );
  });
  it("sums public metrics into engagements", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      text: "Metrics",
      idempotencyKey: "m",
    });
    expect(await target.publisher.metrics({ connection: target.connection, remoteId })).toEqual({
      impressions: 120,
      engagements: 7,
    });
    target.simulate.removed(remoteId);
    expect(await target.publisher.metrics({ connection: target.connection, remoteId })).toBeNull();
  });
  it("labels the account by handle and refuses media for now", async () => {
    const target = await make();
    expect(await target.publisher.label(target.connection)).toBe("@owner");
    await expectFailure(
      target.publisher.publish({
        connection: target.connection,
        text: "Pic",
        media: [{ url: "https://example.com/a.png" }],
        idempotencyKey: "pic",
      }),
      "provider",
      SECRET,
    );
    expect(target.writes()).toBe(0);
  });
  it("deletes a thread's replies and its head, one DELETE each", async () => {
    const target = await make();
    const receipt = await target.publisher.publish({
      connection: target.connection,
      text: "One",
      parts: ["Two", "Three"],
      idempotencyKey: "thread",
    });
    const parts = receipt.parts ?? [];
    expect(parts).toHaveLength(2);
    for (const remoteId of [...parts].reverse()) {
      await target.publisher.remove({ connection: target.connection, remoteId });
    }
    await target.publisher.remove({ connection: target.connection, remoteId: receipt.remoteId });
    const deletes = target.stub.calls.filter((call) => call.method === "DELETE");
    expect(deletes.map((call) => call.url.href)).toEqual(
      [parts[1], parts[0], receipt.remoteId].map((id) => `https://api.x.com/2/tweets/${id}`),
    );
    for (const call of deletes) {
      expect(call.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
      expect(call.body).toBeNull();
    }
    expect(target.gone).toEqual(new Set([receipt.remoteId, ...parts]));
  });
  it("counts a delete done on 404 or not found, and refuses one X doesn't confirm", async () => {
    const vault = createMemoryVault();
    const connection = await storeConnection(vault, { accessToken: SECRET });
    /** One delete against an X that gives this answer. */
    const remove = (reply: { status: number; json?: unknown }) => {
      const stub = createStubFetch(() => reply);
      const publisher = createXSocialPublisher({ vault, fetch: stub.fetch, now });
      return publisher.remove({ connection, remoteId: "1700000000000000001" });
    };
    await remove({ status: 404, json: NOT_FOUND });
    await remove({ status: 200, json: NOT_FOUND });
    await remove({ status: 200, json: { data: { deleted: true } } });
    for (const reply of [
      { status: 200, json: { data: { deleted: false } } },
      { status: 200, json: {} },
      { status: 403, json: { title: "Forbidden" } },
      { status: 500 },
    ]) {
      await expectFailure(remove(reply), "provider", SECRET);
    }
    await expectFailure(remove({ status: 401 }), "auth", SECRET);
    await expectFailure(remove({ status: 429 }), "rate_limit", SECRET);
  });
  it("refuses an id that isn't X's before any call", async () => {
    const target = await make();
    for (const remoteId of ["", "12/likes", "../users/me", "1".repeat(31)]) {
      await expectFailure(
        target.publisher.remove({ connection: target.connection, remoteId }),
        "provider",
        SECRET,
      );
    }
    expect(target.stub.calls).toHaveLength(0);
  });
  it("resolves a read only when X answered it, so only those are charged", async () => {
    const target = await make();
    const { remoteId } = await target.publisher.publish({
      connection: target.connection,
      text: "Paid reads",
      idempotencyKey: "reads",
    });
    const read = { connection: target.connection, remoteId };
    target.stub.failNext(404);
    expect(await target.publisher.metrics(read)).toBeNull();
    target.stub.failNext(404);
    expect(await target.publisher.verify(read)).toBe("removed");
    // A refusal reads as the provider's, never as a bad token, so the connection stays.
    target.stub.failNext(403);
    await expectFailure(target.publisher.metrics(read), "provider", SECRET);
    target.stub.failNext(403);
    expect(await target.publisher.verify(read)).toBe("unknown");
    target.stub.failNext(429);
    await expectFailure(target.publisher.metrics(read), "rate_limit", SECRET);
    target.stub.failNext(429);
    await expectFailure(target.publisher.verify(read), "rate_limit", SECRET);
    target.stub.failNext(503);
    await expectFailure(target.publisher.metrics(read), "provider", SECRET);
  });
  it("surfaces a bad token on verify instead of guessing", async () => {
    const target = await make();
    target.simulate.unauthorized();
    await expectFailure(
      target.publisher.verify({ connection: target.connection, remoteId: "1" }),
      "auth",
      SECRET,
    );
    await expectFailure(
      target.publisher.verify({ connection: target.connection, remoteId: "not-an-id" }),
      "provider",
      SECRET,
    );
  });
});
