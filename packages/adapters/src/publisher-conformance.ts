import { inspect } from "node:util";
import type { DeliveryFailure } from "@hush/contracts";
import type {
  CmsPublisher,
  ConnectionTokenBlob,
  RepoProvider,
  SafeFetch,
  SecretRef,
  SecretVault,
  SiteAnalytics,
  SiteAudit,
  SocialPublisher,
} from "@hush/core";
import { DeliveryError, encodeConnectionToken, FetchFailedError, UnsafeUrlError } from "@hush/core";
import { describe, expect, it } from "vitest";

/**
 * The one conformance suite every publisher passes, fake and real alike:
 * receipts, idempotency by key, liveness, take down where the adapter can,
 * fixed failure codes, and that the token travels only in the Authorization
 * header and never in a URL, a body or a thrown error. A real adapter runs
 * over `createStubFetch` with its own routes, which answer in the
 * provider's documented shapes; a fake runs as is. Test files import this
 * module; it is not part of the package's exports.
 */
export interface RecordedCall {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
  /** The body parsed as JSON, or null. */
  json: unknown;
}

export interface StubReply {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export type StubRoute = (call: RecordedCall) => StubReply | undefined;

export interface StubFetch {
  fetch: typeof fetch;
  calls: RecordedCall[];
  /** The next request gets this status with an empty body, or no response at all. */
  failNext(status: number | "offline"): void;
}

export function createStubFetch(route: StubRoute): StubFetch {
  const calls: RecordedCall[] = [];
  let pending: number | "offline" | null = null;
  const fetcher: typeof fetch = async (input, init) => {
    const body = typeof init?.body === "string" ? init.body : null;
    let json: unknown = null;
    if (body !== null) {
      try {
        json = JSON.parse(body);
      } catch {
        json = null;
      }
    }
    const call: RecordedCall = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body,
      json,
    };
    calls.push(call);
    if (pending !== null) {
      const failure = pending;
      pending = null;
      if (failure === "offline") throw new TypeError("fetch failed");
      return new Response("", { status: failure });
    }
    const reply = route(call);
    if (!reply) throw new Error(`Unrouted ${call.method} ${call.url.pathname}`);
    const status = reply.status ?? 200;
    const text = reply.text ?? (reply.json === undefined ? "" : JSON.stringify(reply.json));
    // A 204 or 304 carries no body at all, as a provider sends it.
    const payload = status === 204 || status === 304 ? null : text;
    return new Response(payload, { status, headers: reply.headers ?? {} });
  };
  return {
    fetch: fetcher,
    calls,
    failNext(status) {
      pending = status;
    },
  };
}

/** Seals a blob the way core does at connect time; `aad` is the connection id it belongs to. */
export function storeConnection(vault: SecretVault, blob: ConnectionTokenBlob): Promise<SecretRef> {
  return vault.put(encodeConnectionToken(blob), "connection-test");
}

export interface StubPage {
  status: number;
  text: string;
}

/** A SafeFetch over a map of pages; an unknown URL fails like an unreachable host. */
export function createStubSafeFetch(): { safeFetch: SafeFetch; pages: Map<string, StubPage> } {
  const pages = new Map<string, StubPage>();
  return {
    pages,
    safeFetch: {
      async fetchText(url) {
        const page = pages.get(url);
        if (!page) throw new FetchFailedError("network");
        return { status: page.status, finalUrl: url, text: page.text, contentType: "text/html" };
      },
    },
  };
}

/** How a test makes the provider misbehave, the same way for a stub and a fake. */
export interface Simulation {
  unauthorized(): void;
  rateLimited(): void;
  outage(): void;
  offline(): void;
  /** The provider now reports this post or page gone. */
  removed(remoteId: string): void;
}

export function stubSimulation(stub: StubFetch, gone: Set<string>): Simulation {
  return {
    unauthorized: () => stub.failNext(401),
    rateLimited: () => stub.failNext(429),
    outage: () => stub.failNext(500),
    offline: () => stub.failNext("offline"),
    removed: (remoteId) => gone.add(remoteId),
  };
}

export function fakeSimulation(fake: {
  failNext(reason: DeliveryFailure): void;
  markRemoved?(remoteId: string): void;
}): Simulation {
  return {
    unauthorized: () => fake.failNext("auth"),
    rateLimited: () => fake.failNext("rate_limit"),
    outage: () => fake.failNext("provider"),
    offline: () => fake.failNext("network"),
    removed: (remoteId) => fake.markRemoved?.(remoteId),
  };
}

export interface ConformanceTarget<P> {
  publisher: P;
  connection: SecretRef;
  /** The plaintext the vault holds for `connection`, so the suite can assert it never leaks. */
  secret: string;
  /** The recorded transport of a real adapter; absent for a fake. */
  stub?: StubFetch;
  /** Posts, pages or pull requests created so far. */
  writes(): number;
  simulate: Simulation;
  /** The same credential under a fresh SecretRef, as core leaves it after a token refresh. */
  refresh?(): Promise<SecretRef>;
}

export interface CmsTarget extends ConformanceTarget<CmsPublisher> {
  /** The public site `verify` reads, when the adapter reads one over SafeFetch. */
  pages?: Map<string, StubPage>;
  /** Whether the provider's own store has this page on the live site; required with `unpublish`. */
  isLive?(remoteId: string): boolean;
}

export interface SocialTarget extends ConformanceTarget<SocialPublisher> {
  remoteIdPattern: RegExp;
}

export interface AuditTarget {
  audit: SiteAudit;
  stub?: StubFetch;
  /** The API key, when one is configured. */
  secret?: string;
  simulate: Pick<Simulation, "rateLimited" | "outage" | "offline">;
}

type Make<T> = () => Promise<T>;
let keys = 0;
export function freshKey(): string {
  keys += 1;
  return `key-${keys}`;
}

export async function expectFailure(
  work: Promise<unknown>,
  reason: DeliveryFailure,
  secret: string,
): Promise<void> {
  const error = await work.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(DeliveryError);
  expect((error as DeliveryError).reason).toBe(reason);
  expect((error as Error).message).not.toContain(secret);
  expect(inspect(error)).not.toContain(secret);
}

/** Every call carried the Authorization header, and the raw secret rode nowhere else. */
export function expectTokenOnlyInHeader(stub: StubFetch, secret: string): void {
  expect(stub.calls.length).toBeGreaterThan(0);
  for (const call of stub.calls) {
    expect(call.headers.get("authorization")).toBeTruthy();
    expect(call.url.href).not.toContain(secret);
    expect(call.url.href).not.toContain(encodeURIComponent(secret));
    expect(call.body ?? "").not.toContain(secret);
  }
}

const FAILURES: [keyof Simulation, DeliveryFailure][] = [
  ["unauthorized", "auth"],
  ["rateLimited", "rate_limit"],
  ["outage", "provider"],
  ["offline", "network"],
];

/**
 * Every simulated failure surfaces as its fixed code with the token in no
 * error, and the token rides only in the Authorization header. `prepare`
 * runs before the failure is armed, so the failure meets the call under
 * test; it returns the attempt, or null when the target has nothing to test.
 */
function failureMappingCases<T extends ConformanceTarget<unknown>>(
  make: Make<T>,
  prepare: (target: T) => Promise<((target: T) => Promise<unknown>) | null>,
): void {
  for (const [simulation, reason] of FAILURES) {
    it(`maps ${simulation} to "${reason}" without the token in the error`, async () => {
      const target = await make();
      const attempt = await prepare(target);
      if (!attempt) return;
      target.simulate[simulation]("");
      await expectFailure(attempt(target), reason, target.secret);
    });
  }
  it("a missing secret means reconnect", async () => {
    const target = await make();
    const attempt = await prepare(target);
    if (!attempt) return;
    await expectFailure(
      attempt({ ...target, connection: { id: "missing" } }),
      "auth",
      target.secret,
    );
  });
  it("sends the token only in the Authorization header", async () => {
    const target = await make();
    const attempt = await prepare(target);
    if (!attempt) return;
    await attempt(target);
    if (target.stub) expectTokenOnlyInHeader(target.stub, target.secret);
  });
}

function failureCases<T extends ConformanceTarget<unknown>>(
  make: Make<T>,
  attempt: (target: T) => Promise<unknown>,
  options: { writes: boolean } = { writes: true },
): void {
  failureMappingCases(make, async () => attempt);
  it("a failed attempt leaves its key free for the retry", async () => {
    const target = await make();
    target.simulate.outage();
    await expect(attempt(target)).rejects.toBeInstanceOf(DeliveryError);
    const before = target.writes();
    await attempt(target);
    expect(target.writes()).toBe(options.writes ? before + 1 : before);
  });
}

/**
 * Core swaps a connection's SecretRef on every token refresh; a retried
 * delivery then arrives with the same key under a new ref and must still
 * find its receipt.
 */
function refreshedRetryCase<T extends ConformanceTarget<unknown>>(
  make: Make<T>,
  attempt: (target: T) => Promise<unknown>,
): void {
  it("a retry through a refreshed token writes nothing new", async () => {
    const target = await make();
    if (!target.refresh) return;
    const first = await attempt(target);
    const refreshed = await target.refresh();
    expect(refreshed.id).not.toBe(target.connection.id);
    expect(await attempt({ ...target, connection: refreshed })).toEqual(first);
    expect(target.writes()).toBe(1);
  });
}

export function socialPublisherConformance(name: string, make: Make<SocialTarget>): void {
  describe(`${name} SocialPublisher conformance`, () => {
    // Different keys carry different text: a network may refuse a duplicate.
    const post = (target: SocialTarget, key = freshKey()) =>
      target.publisher.publish({
        connection: target.connection,
        text: `Hello from Hush (${key})`,
        idempotencyKey: key,
      });
    it("posts once per idempotency key and returns a receipt", async () => {
      const target = await make();
      const first = await post(target, "same");
      expect(first.remoteId).toMatch(target.remoteIdPattern);
      expect(first.at).toBeInstanceOf(Date);
      const again = await post(target, "same");
      expect(again.remoteId).toBe(first.remoteId);
      expect(target.writes()).toBe(1);
      await post(target, "other");
      expect(target.writes()).toBe(2);
    });
    it("estimates a non-negative cost, no lower with a link", async () => {
      const { publisher } = await make();
      const plain = publisher.estimateCents({ text: "Hello" });
      const linked = publisher.estimateCents({ text: "Hello https://example.com/" });
      expect(plain).toBeGreaterThanOrEqual(0);
      expect(linked).toBeGreaterThanOrEqual(plain);
    });
    it("verifies live, removed and unknown", async () => {
      const target = await make();
      const { remoteId } = await post(target);
      const live = () => target.publisher.verify({ connection: target.connection, remoteId });
      expect(await live()).toBe("live");
      target.simulate.outage();
      expect(await live()).toBe("unknown");
      target.simulate.removed(remoteId);
      expect(await live()).toBe("removed");
    });
    it("reads metrics as numbers or null", async () => {
      const target = await make();
      if (!target.publisher.metrics) return;
      const { remoteId } = await post(target);
      const metrics = await target.publisher.metrics({ connection: target.connection, remoteId });
      if (metrics === null) return;
      for (const value of Object.values(metrics)) expect(typeof value).toBe("number");
    });
    it("labels the account with a short string or null", async () => {
      const target = await make();
      const label = await target.publisher.label(target.connection);
      if (label !== null) expect(label.length).toBeLessThanOrEqual(200);
    });
    failureCases(make, (target) => post(target));
    refreshedRetryCase(make, (target) => post(target, "refreshed"));
    describe("take down", () => {
      const remove = (target: SocialTarget, remoteId: string) =>
        target.publisher.remove?.({ connection: target.connection, remoteId });
      it("deletes a post, and one already gone counts as done", async () => {
        const target = await make();
        if (!target.publisher.remove) return;
        const { remoteId } = await post(target);
        await remove(target, remoteId);
        expect(await target.publisher.verify({ connection: target.connection, remoteId })).toBe(
          "removed",
        );
        await remove(target, remoteId);
        const other = await post(target);
        target.simulate.removed(other.remoteId);
        await remove(target, other.remoteId);
      });
      failureMappingCases(make, async (target) => {
        if (!target.publisher.remove) return null;
        const { remoteId } = await post(target);
        return (attempt) => remove(attempt, remoteId) ?? Promise.resolve();
      });
    });
  });
}

const ARTICLE = {
  title: "Hello, world",
  slug: "hello-world",
  body: "<p>First post.</p>",
  summary: "A first post",
};

export function cmsPublisherConformance(name: string, make: Make<CmsTarget>): void {
  describe(`${name} CmsPublisher conformance`, () => {
    const destinationOf = async (target: CmsTarget) => {
      const [first] = await target.publisher.destinations(target.connection);
      if (!first) throw new Error("No destination");
      return first.id;
    };
    const publish = async (
      target: CmsTarget,
      status: "draft" | "publish" | { at: Date } = "draft",
      key = freshKey(),
      slug = ARTICLE.slug,
    ) =>
      target.publisher.publish({
        connection: target.connection,
        destination: await destinationOf(target),
        article: { ...ARTICLE, slug },
        mapping: {},
        status,
        idempotencyKey: key,
      });
    it("lists destinations with the provider's names and bounded fields", async () => {
      const target = await make();
      const destinations = await target.publisher.destinations(target.connection);
      expect(destinations.length).toBeGreaterThan(0);
      for (const destination of destinations) {
        expect(destination.id).toMatch(/^[^:]/);
        expect(destination.name.length).toBeGreaterThan(0);
        expect(destination.name.length).toBeLessThanOrEqual(120);
        expect(destination.fields.length).toBeLessThanOrEqual(40);
        for (const field of destination.fields) {
          expect(field.id.length).toBeLessThanOrEqual(64);
          expect(field.type.length).toBeLessThanOrEqual(32);
        }
      }
    });
    it("publishes a draft once per key, and a slug once at all", async () => {
      const target = await make();
      const first = await publish(target, "draft", "same");
      expect(first.remoteId.length).toBeGreaterThan(0);
      expect(first.status.length).toBeGreaterThan(0);
      if (first.url !== null) expect(first.url).toMatch(/^https:\/\//);
      const again = await publish(target, "draft", "same");
      expect(again.remoteId).toBe(first.remoteId);
      expect(target.writes()).toBe(1);
      const retried = await publish(target, "draft", "other-key");
      expect(retried.remoteId).toBe(first.remoteId);
      expect(target.writes()).toBe(1);
      await publish(target, "draft", "third-key", "second-post");
      expect(target.writes()).toBe(2);
    });
    it("never sends live over a draft its slug finds, and a live retry finds its own page", async () => {
      // An owner's own draft at that slug stays theirs: nothing goes live, nothing reads live.
      const target = await make();
      await publish(target, "draft", freshKey(), "owners-draft");
      const writes = target.writes();
      await expectFailure(
        publish(target, "publish", freshKey(), "owners-draft"),
        "provider",
        target.secret,
      );
      expect(target.writes()).toBe(writes);
      const live = await publish(target, "publish", freshKey(), "live-twice");
      const again = await publish(target, "publish", freshKey(), "live-twice");
      expect(again.remoteId).toBe(live.remoteId);
      if (target.isLive) expect(target.isLive(live.remoteId)).toBe(true);
    });
    it("publishes live and scheduled", async () => {
      const target = await make();
      const live = await publish(target, "publish", freshKey(), "live-post");
      expect(live.status.length).toBeGreaterThan(0);
      const scheduled = await publish(
        target,
        { at: new Date("2027-01-01T10:00:00.000Z") },
        freshKey(),
        "later-post",
      );
      expect(scheduled.status.length).toBeGreaterThan(0);
    });
    it("updates a page and its meta", async () => {
      const target = await make();
      const { remoteId } = await publish(target);
      const destination = await destinationOf(target);
      const updated = await target.publisher.update({
        connection: target.connection,
        destination,
        remoteId,
        article: { ...ARTICLE, body: "<p>Edited.</p>" },
        mapping: {},
      });
      if (updated.url !== null) expect(updated.url).toMatch(/^https:\/\//);
      if (!target.publisher.updateMeta) return;
      const meta = await target.publisher.updateMeta({
        connection: target.connection,
        destination,
        remoteId,
        meta: { title: "Hello", description: "A first post" },
      });
      expect(["applied", "manual"]).toContain(meta);
    });
    it("verifies a page as live, missing or unknown", async () => {
      const target = await make();
      if (target.pages) {
        const url = "https://blog.example.com/hello-world";
        target.pages.set(url, { status: 200, text: "<html><title>Hello &amp; world</title>" });
        expect(await target.publisher.verify({ url })).toEqual({
          state: "live",
          title: "Hello & world",
        });
        target.pages.set(url, { status: 200, text: "<title>Big &#99999999999; &#x1F600;</title>" });
        expect(await target.publisher.verify({ url })).toEqual({
          state: "live",
          title: "Big &#99999999999; \u{1F600}",
        });
        target.pages.set(url, { status: 404, text: "" });
        expect((await target.publisher.verify({ url })).state).toBe("missing");
        target.pages.delete(url);
        expect((await target.publisher.verify({ url })).state).toBe("unknown");
        expect((await target.publisher.verify({ url: "http://localhost/x" })).state).toBe(
          "unknown",
        );
        return;
      }
      const receipt = await publish(target);
      expect(receipt.url).not.toBeNull();
      expect((await target.publisher.verify({ url: receipt.url ?? "" })).state).toBe("live");
      target.simulate.removed(receipt.remoteId);
      expect((await target.publisher.verify({ url: receipt.url ?? "" })).state).toBe("missing");
    });
    it("labels the site with a short string or null", async () => {
      const target = await make();
      const label = await target.publisher.label(target.connection);
      if (label !== null) expect(label.length).toBeLessThanOrEqual(200);
    });
    failureCases(make, (target) => publish(target, "draft", freshKey(), `post-${freshKey()}`));
    refreshedRetryCase(make, (target) => publish(target, "draft", "refreshed", "refreshed-post"));
    describe("take down", () => {
      const unpublish = async (target: CmsTarget, destination: string, remoteId: string) =>
        target.publisher.unpublish?.({ connection: target.connection, destination, remoteId });
      it("takes a live page back to draft, and one already off counts as done", async () => {
        const target = await make();
        if (!target.publisher.unpublish) return;
        expect(target.isLive).toBeTypeOf("function");
        const destination = await destinationOf(target);
        const { remoteId } = await publish(target, "publish", freshKey(), "live-post");
        expect(target.isLive?.(remoteId)).toBe(true);
        await unpublish(target, destination, remoteId);
        expect(target.isLive?.(remoteId)).toBe(false);
        await unpublish(target, destination, remoteId);
        const other = await publish(target, "publish", freshKey(), "other-post");
        target.simulate.removed(other.remoteId);
        await unpublish(target, destination, other.remoteId);
      });
      it("never sends a taken-down page live again by its slug", async () => {
        const target = await make();
        if (!target.publisher.unpublish) return;
        const destination = await destinationOf(target);
        const { remoteId } = await publish(target, "publish", freshKey(), "taken-down");
        await unpublish(target, destination, remoteId);
        await expectFailure(
          publish(target, "publish", freshKey(), "taken-down"),
          "provider",
          target.secret,
        );
        expect(target.isLive?.(remoteId)).toBe(false);
      });
      it("fails on a 404 that isn't the provider saying the page is gone, leaving it live", async () => {
        // A proxy, a moved site or a dead route answers 404 too: that is no take down.
        const target = await make();
        if (!target.publisher.unpublish || !target.stub) return;
        const destination = await destinationOf(target);
        const { remoteId } = await publish(target, "publish", freshKey(), "live-post");
        target.stub.failNext(404);
        await expectFailure(unpublish(target, destination, remoteId), "provider", target.secret);
        expect(target.isLive?.(remoteId)).toBe(true);
        // The provider's own answer still takes it down.
        await unpublish(target, destination, remoteId);
        expect(target.isLive?.(remoteId)).toBe(false);
      });
      failureMappingCases(make, async (target) => {
        if (!target.publisher.unpublish) return null;
        const destination = await destinationOf(target);
        const { remoteId } = await publish(target, "publish", freshKey(), "live-post");
        return (attempt) => unpublish(attempt, destination, remoteId);
      });
    });
  });
}

export function repoProviderConformance(name: string, make: Make<ConformanceTarget<RepoProvider>>) {
  describe(`${name} RepoProvider conformance`, () => {
    const repoOf = async (target: ConformanceTarget<RepoProvider>) => {
      const [first] = await target.publisher.listRepos(target.connection);
      if (!first) throw new Error("No repo");
      return first;
    };
    const propose = async (
      target: ConformanceTarget<RepoProvider>,
      key = freshKey(),
      branch = "hush/fix-title",
    ) => {
      const repo = await repoOf(target);
      await target.publisher.pushFiles({
        connection: target.connection,
        repoId: repo.id,
        branch,
        message: "Fix the title",
        files: [{ path: "docs/index.md", content: "# Hello\n" }],
      });
      return target.publisher.openPullRequest({
        connection: target.connection,
        repoId: repo.id,
        head: branch,
        base: repo.defaultBranch,
        title: "Fix the title",
        body: "Proposed by Hush.",
        idempotencyKey: key,
      });
    };
    it("names an https install page carrying the state", async () => {
      const { publisher } = await make();
      const url = new URL(publisher.installUrl("state/one"));
      expect(url.protocol).toBe("https:");
      expect(url.searchParams.get("state")).toBe("state/one");
    });
    it("lists repos with ids, names and default branches", async () => {
      const target = await make();
      const repos = await target.publisher.listRepos(target.connection);
      expect(repos.length).toBeGreaterThan(0);
      for (const repo of repos) {
        expect(repo.id.length).toBeGreaterThan(0);
        expect(repo.fullName).toMatch(/^[\w.-]+\/[\w.-]+$/);
        expect(repo.defaultBranch.length).toBeGreaterThan(0);
      }
    });
    it("opens one pull request per key, and one per head branch at all", async () => {
      const target = await make();
      const first = await propose(target, "same");
      expect(first.number).toBeGreaterThanOrEqual(1);
      expect(first.headSha.length).toBeGreaterThan(0);
      expect(first.fullName).toMatch(/^[\w.-]+\/[\w.-]+$/);
      const again = await propose(target, "same");
      expect(again.number).toBe(first.number);
      expect(target.writes()).toBe(1);
      const retried = await propose(target, "other-key");
      expect(retried.number).toBe(first.number);
      expect(target.writes()).toBe(1);
      const second = await propose(target, "third-key", "hush/second");
      expect(second.number).not.toBe(first.number);
      expect(target.writes()).toBe(2);
    });
    it("reports a fresh pull request open", async () => {
      const target = await make();
      const repo = await repoOf(target);
      const { number } = await propose(target);
      expect(await target.publisher.pullRequestState(target.connection, repo.id, number)).toBe(
        "open",
      );
    });
    it("hands out a clone credential as an opaque ref with an expiry", async () => {
      const target = await make();
      const repo = await repoOf(target);
      if (target.publisher.provider === "github_app") {
        // GitHub uses scoped broker operations; installation tokens never leave the adapter.
        await expectFailure(
          target.publisher.cloneCredential(target.connection, repo.id),
          "provider",
          target.secret,
        );
        return;
      }
      const credential = await target.publisher.cloneCredential(target.connection, repo.id);
      expect(credential.credential.id.length).toBeGreaterThan(0);
      expect(Number.isNaN(credential.expiresAt.getTime())).toBe(false);
      expect(inspect(credential)).not.toContain(target.secret);
    });
    it("labels the account with a short string or null", async () => {
      const target = await make();
      const label = await target.publisher.label(target.connection);
      if (label !== null) expect(label.length).toBeLessThanOrEqual(200);
    });
    failureCases(make, (target) => propose(target, freshKey(), `hush/${freshKey()}`));
    refreshedRetryCase(make, (target) => propose(target, "refreshed", "hush/refreshed"));
  });
}

const RANGE = { start: "2026-01-01", end: "2026-01-07" };

export function siteAnalyticsConformance(
  name: string,
  make: Make<ConformanceTarget<SiteAnalytics>>,
): void {
  describe(`${name} SiteAnalytics conformance`, () => {
    const sitesOf = async (target: ConformanceTarget<SiteAnalytics>) => {
      const sites = await target.publisher.sites(target.connection);
      const search = sites.find((site) => site.kind === "search");
      const traffic = sites.find((site) => site.kind === "traffic");
      if (!search || !traffic) throw new Error("Need a search and a traffic site");
      return { search, traffic };
    };
    it("lists search and traffic properties", async () => {
      const target = await make();
      const { search, traffic } = await sitesOf(target);
      expect(search.name.length).toBeGreaterThan(0);
      expect(traffic.name.length).toBeGreaterThan(0);
    });
    it("reads queries as bounded aggregate rows", async () => {
      const target = await make();
      const { search } = await sitesOf(target);
      const rows = await target.publisher.queries({
        connection: target.connection,
        site: search.id,
        range: RANGE,
        limit: 2,
      });
      expect(rows.length).toBeLessThanOrEqual(2);
      for (const row of rows) {
        expect(row.key.length).toBeGreaterThan(0);
        expect(typeof row.clicks).toBe("number");
        expect(typeof row.impressions).toBe("number");
      }
    });
    it("reads pages for search and traffic, and by campaign", async () => {
      const target = await make();
      const { search, traffic } = await sitesOf(target);
      const searchRows = await target.publisher.pages({
        connection: target.connection,
        site: search.id,
        range: RANGE,
      });
      for (const row of searchRows) expect(typeof row.clicks).toBe("number");
      const trafficRows = await target.publisher.pages({
        connection: target.connection,
        site: traffic.id,
        range: RANGE,
      });
      for (const row of trafficRows) expect(typeof row.sessions).toBe("number");
      const campaign = await target.publisher.pages({
        connection: target.connection,
        site: traffic.id,
        range: RANGE,
        filter: { utmCampaign: "item-1" },
      });
      for (const row of campaign) expect(typeof row.sessions).toBe("number");
    });
    it("refuses queries against a traffic property", async () => {
      const target = await make();
      const { traffic } = await sitesOf(target);
      await expectFailure(
        target.publisher.queries({
          connection: target.connection,
          site: traffic.id,
          range: RANGE,
          limit: 5,
        }),
        "provider",
        target.secret,
      );
    });
    it("inspects a URL when it can", async () => {
      const target = await make();
      if (!target.publisher.inspect) return;
      const { search } = await sitesOf(target);
      const result = await target.publisher.inspect({
        connection: target.connection,
        site: search.id,
        url: "https://fake.invalid/",
      });
      expect(typeof result.indexed).toBe("boolean");
    });
    it("labels the property with a short string or null", async () => {
      const target = await make();
      const label = await target.publisher.label(target.connection);
      if (label !== null) expect(label.length).toBeLessThanOrEqual(200);
    });
    failureCases(
      make,
      async (target) => {
        const { search } = await sitesOf(target);
        return target.publisher.queries({
          connection: target.connection,
          site: search.id,
          range: RANGE,
          limit: 3,
        });
      },
      { writes: false },
    );
  });
}

export function siteAuditConformance(name: string, make: Make<AuditTarget>): void {
  describe(`${name} SiteAudit conformance`, () => {
    const run = (target: AuditTarget, strategy: "mobile" | "desktop" = "mobile") =>
      target.audit.audit({ url: "https://example.com/", strategy });
    it("scores a public page 0..100 with issues and a time", async () => {
      const target = await make();
      const result = await run(target);
      expect(result.at).toBeInstanceOf(Date);
      expect(Object.keys(result.scores).length).toBeGreaterThan(0);
      for (const score of Object.values(result.scores)) {
        expect(Number.isInteger(score)).toBe(true);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(100);
      }
      for (const issue of result.issues) {
        expect(issue.id.length).toBeGreaterThan(0);
        expect(issue.title.length).toBeGreaterThan(0);
      }
      if (result.lcpMs !== undefined) expect(result.lcpMs).toBeGreaterThanOrEqual(0);
    });
    it("refuses a URL the policy refuses before any call", async () => {
      const target = await make();
      await expect(
        target.audit.audit({ url: "http://localhost/admin", strategy: "mobile" }),
      ).rejects.toBeInstanceOf(UnsafeUrlError);
      await expect(
        target.audit.audit({ url: "https://10.0.0.1/", strategy: "desktop" }),
      ).rejects.toBeInstanceOf(UnsafeUrlError);
      expect(target.stub?.calls ?? []).toHaveLength(0);
    });
    const cases: [keyof AuditTarget["simulate"], DeliveryFailure][] = [
      ["rateLimited", "rate_limit"],
      ["outage", "provider"],
      ["offline", "network"],
    ];
    for (const [simulation, reason] of cases) {
      it(`maps ${simulation} to "${reason}"`, async () => {
        const target = await make();
        target.simulate[simulation]();
        await expectFailure(run(target), reason, target.secret ?? "\u0000");
      });
    }
    it("keeps the key, if any, out of the URL", async () => {
      const target = await make();
      await run(target, "desktop");
      if (!target.stub || !target.secret) return;
      for (const call of target.stub.calls) {
        expect(call.url.href).not.toContain(target.secret);
      }
    });
  });
}
