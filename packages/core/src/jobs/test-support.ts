import { createHash } from "node:crypto";
import type { Destination } from "@hush/contracts";
import { destinationId, MARKETING_ITEMS_LIST_MAX } from "@hush/contracts";
import type { ConnectionDeps } from "../connections.js";
import type { Connection, MarketingItem } from "../domain.js";
import type {
  AnalyticsRow,
  CmsPublisher,
  SiteAnalytics,
  SiteAudit,
  SocialPublisher,
} from "../integrations/index.js";
import { createProviderRegistry, encodeConnectionToken } from "../integrations/index.js";
import type { JobName, JobPayload, JobQueue } from "../jobs.js";
import type { BotLocks } from "../locks.js";
import { createBotLocks } from "../locks.js";
import { nextMarketingScanAt } from "../marketing-items.js";
import { autopilotSpendOf, isOwnerPublished } from "../memory.js";
import type { MarketingItemRepo, Repos } from "../repos.js";
import { MarketingItemConflictError } from "../repos.js";
import type { SafeFetch, SafeFetchOptions, SafeFetchResult } from "../safe-fetch.js";
import { FetchFailedError, SAFE_FETCH_REDIRECTS_MAX, UnsafeUrlError } from "../safe-fetch.js";
import type { MemoryVault, SecretVault } from "../secret-vault.js";
import { createMemoryVault } from "../secret-vault.js";
import { parseAllowedUrl } from "../url-policy.js";

/**
 * Test-only: a scripted SafeFetch and a minimal in-memory item repository,
 * so job tests run offline against canned pages. Not exported from the
 * package entry point.
 */
export interface FakeRoute {
  status?: number;
  text?: string;
  contentType?: string;
  /** Answers with a 302 to this URL. */
  redirectTo?: string;
  /** Throws instead of answering. */
  error?: Error;
}

export interface FakeSafeFetch extends SafeFetch {
  calls: { url: string; options: SafeFetchOptions }[];
  set(url: string, route: FakeRoute | string): void;
}

export function createFakeSafeFetch(
  routes: Record<string, FakeRoute | string> = {},
): FakeSafeFetch {
  const table = new Map<string, FakeRoute>();
  const set = (url: string, route: FakeRoute | string) => {
    table.set(url, typeof route === "string" ? { text: route } : route);
  };
  for (const [url, route] of Object.entries(routes)) set(url, route);
  const calls: FakeSafeFetch["calls"] = [];
  return {
    calls,
    set,
    async fetchText(url, options) {
      calls.push({ url, options });
      let current = url;
      for (let hop = 0; hop <= SAFE_FETCH_REDIRECTS_MAX; hop += 1) {
        if (!parseAllowedUrl(current)) throw new UnsafeUrlError();
        const route = table.get(current) ?? { status: 404, text: "" };
        if (route.error) throw route.error;
        if (route.redirectTo) {
          current = new URL(route.redirectTo, current).href;
          continue;
        }
        const text = route.text ?? "";
        const bytes = Buffer.from(text, "utf8");
        const result: SafeFetchResult = {
          status: route.status ?? 200,
          finalUrl: current,
          text:
            bytes.length > options.maxBytes
              ? bytes.subarray(0, options.maxBytes).toString("utf8")
              : text,
          contentType: route.contentType ?? "text/html; charset=utf-8",
        };
        return result;
      }
      throw new FetchFailedError("redirects");
    },
  };
}

const copy = (item: MarketingItem): MarketingItem => ({
  ...item,
  checks: item.checks.map((check) => ({ ...check })),
  metrics: item.metrics.map((entry) => ({ ...entry, values: { ...entry.values } })),
  ...(item.remoteParts ? { remoteParts: [...item.remoteParts] } : {}),
});

/** The spec's MarketingItemRepo over a Map, for tests that predate the memory repo. */
export function createTestItemRepo(): MarketingItemRepo {
  const items = new Map<string, MarketingItem>();
  return {
    async create(item) {
      if (items.has(item.id)) throw new Error("Item exists");
      items.set(item.id, copy(item));
    },
    async findById(id) {
      const item = items.get(id);
      return item ? copy(item) : null;
    },
    async listByBot(botId, filter = {}, limit = MARKETING_ITEMS_LIST_MAX) {
      return [...items.values()]
        .filter(
          (item) =>
            item.botId === botId &&
            (!filter.status || filter.status.includes(item.status)) &&
            (!filter.channel || item.channel === filter.channel) &&
            (!filter.destinationId || item.destinationId === filter.destinationId) &&
            (!filter.createdSince || item.createdAt >= filter.createdSince),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(copy);
    },
    async update(item) {
      const stored = items.get(item.id);
      if (!stored || stored.version !== item.version) throw new MarketingItemConflictError();
      const next = copy({ ...item, version: item.version + 1 });
      items.set(item.id, next);
      return copy(next);
    },
    async listDue(now, limit = MARKETING_ITEMS_LIST_MAX) {
      const dueAt = (item: MarketingItem) =>
        nextMarketingScanAt(item)?.getTime() ?? Number.POSITIVE_INFINITY;
      return [...items.values()]
        .filter((item) => dueAt(item) <= now.getTime())
        .sort((a, b) => dueAt(a) - dueAt(b) || a.id.localeCompare(b.id))
        .slice(0, limit)
        .map(copy);
    },
    async hasOwnerPublished(botId, channel) {
      return [...items.values()].some(
        (item) => item.botId === botId && item.channel === channel && isOwnerPublished(item),
      );
    },
    async autopilotSpentMillicents(botId, channel, since) {
      let spent = 0;
      for (const item of items.values()) {
        if (item.botId === botId && item.channel === channel)
          spent += autopilotSpendOf(item, since);
      }
      return spent;
    },
  };
}

/** A published handoff post with the given overrides; dates relative to nothing. */
export function testItem(overrides: Partial<MarketingItem> = {}): MarketingItem {
  const createdAt = new Date("2026-10-01T09:00:00.000Z");
  return {
    id: "item-1",
    botId: "bot-1",
    kind: "post",
    channel: "x",
    status: "published",
    path: "handoff",
    title: "Launch note",
    body: "We shipped the quiet mode.",
    bodyHash: "a".repeat(64),
    remoteId: "1234567890",
    publishedAt: createdAt,
    checks: [],
    metrics: [],
    version: 1,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

/**
 * Test-only: a provider registry of recording fakes, a connected row with
 * its token sealed in a memory vault, and the hub deps the jobs take.
 */
export interface FakeAdapterOptions {
  /** Thrown by every write; the error's `reason` is what the ledger records. */
  fail?: Error;
}

export interface FakeSocial extends SocialPublisher {
  calls: Parameters<SocialPublisher["publish"]>[0][];
  /** Every post id `remove` was asked to delete, in order. */
  removed: string[];
  /** Every id `metrics` and `verify` read, in order. */
  reads: { method: "metrics" | "verify"; remoteId: string }[];
  /** What `metrics` answers (null: no numbers); a function may throw. */
  metricsAnswer: Awaited<ReturnType<NonNullable<SocialPublisher["metrics"]>>> | (() => never);
  /** What `verify` answers. */
  verifyAnswer: Awaited<ReturnType<SocialPublisher["verify"]>> | (() => never);
  /** Thrown by `remove` when set. */
  removeFails?: Error;
}

/** A digits-only id, as an X post's must be, from a seed. */
function fakePostId(seed: string): string {
  return BigInt(`0x${createHash("sha256").update(seed).digest("hex").slice(0, 14)}`).toString(10);
}

export function createFakeSocial(
  provider: SocialPublisher["provider"] = "fake",
  options: FakeAdapterOptions = {},
): FakeSocial {
  const social: FakeSocial = {
    provider,
    calls: [],
    removed: [],
    reads: [],
    metricsAnswer: { impressions: 120, engagements: 6 },
    verifyAnswer: "live",
    estimateCents: () => 0,
    async publish(input) {
      social.calls.push(input);
      if (options.fail) throw options.fail;
      return {
        remoteId: `${provider}-${input.idempotencyKey.slice(0, 12)}`,
        at: new Date("2026-10-11T12:00:30.000Z"),
        ...(input.parts && input.parts.length > 0
          ? {
              parts: input.parts.map((_, index) =>
                fakePostId(`${input.idempotencyKey}:${index + 1}`),
              ),
            }
          : {}),
      };
    },
    async verify({ remoteId }) {
      social.reads.push({ method: "verify", remoteId });
      const answer = social.verifyAnswer;
      return typeof answer === "function" ? answer() : answer;
    },
    async metrics({ remoteId }) {
      social.reads.push({ method: "metrics", remoteId });
      const answer = social.metricsAnswer;
      return typeof answer === "function" ? answer() : answer;
    },
    async remove({ remoteId }) {
      if (social.removeFails) throw social.removeFails;
      social.removed.push(remoteId);
    },
    async label() {
      return "Fake account";
    },
  };
  return social;
}

export interface FakeCms extends CmsPublisher {
  calls: Parameters<CmsPublisher["publish"]>[0][];
  /** Every article `unpublish` put back to draft, as `destination:remoteId`. */
  unpublished: string[];
  /** Thrown by `unpublish` when set. */
  unpublishFails?: Error;
}

export const FAKE_CMS_FIELDS = [
  { id: "title", type: "PlainText" },
  { id: "post-body", type: "RichText" },
  { id: "slug", type: "PlainText" },
];

export function createFakeCms(options: FakeAdapterOptions = {}): FakeCms {
  const calls: FakeCms["calls"] = [];
  const cms: FakeCms = {
    provider: "fake",
    calls,
    unpublished: [],
    async unpublish({ destination, remoteId }) {
      if (cms.unpublishFails) throw cms.unpublishFails;
      cms.unpublished.push(`${destination}:${remoteId}`);
    },
    async destinations() {
      return [{ id: "blog", name: "Fake blog", fields: FAKE_CMS_FIELDS }];
    },
    async publish(input) {
      calls.push(input);
      if (options.fail) throw options.fail;
      const status = typeof input.status === "string" ? input.status : "future";
      return {
        remoteId: `post-${calls.length}`,
        url: `https://fake.invalid/${input.article.slug}`,
        status,
      };
    },
    async update() {
      return { url: null };
    },
    async verify() {
      return { state: "live" };
    },
    async label() {
      return "Fake site";
    },
  };
  return cms;
}

export interface FakeAnalytics extends SiteAnalytics {
  calls: { method: "sites" | "pages" | "queries"; input: unknown }[];
}

/** Search Console rows by key, GA4 rows by key; `filter` narrows to the one row it names. */
export function createFakeAnalytics(options: FakeAdapterOptions = {}): FakeAnalytics {
  const calls: FakeAnalytics["calls"] = [];
  const search: AnalyticsRow[] = [
    { key: "https://example.com/", clicks: 12, impressions: 340 },
    { key: "https://example.com/launch", clicks: 8, impressions: 200 },
  ];
  const traffic: AnalyticsRow[] = [
    { key: "https://example.com/", sessions: 40 },
    { key: "item-1", sessions: 5 },
  ];
  return {
    provider: "fake",
    calls,
    async sites() {
      calls.push({ method: "sites", input: undefined });
      if (options.fail) throw options.fail;
      return [
        { id: "sc-domain:example.com", name: "example.com", kind: "search" },
        { id: "properties/123", name: "Example GA4", kind: "traffic" },
      ];
    },
    async pages(input) {
      calls.push({ method: "pages", input });
      const rows = input.site === "sc-domain:example.com" ? search : traffic;
      const wanted = input.filter?.page ?? input.filter?.utmCampaign;
      return wanted ? rows.filter((row) => row.key === wanted) : rows;
    },
    async queries(input) {
      calls.push({ method: "queries", input });
      return [
        { key: "quiet planner", clicks: 7, impressions: 90 },
        { key: "shared garden app", clicks: 3, impressions: 40 },
      ];
    },
    async label() {
      return "Fake Google";
    },
  };
}

export interface FakeAudit extends SiteAudit {
  calls: { url: string; strategy: string }[];
}

export function createFakeAudit(options: FakeAdapterOptions = {}): FakeAudit {
  const calls: FakeAudit["calls"] = [];
  return {
    calls,
    async audit(input) {
      calls.push(input);
      if (options.fail) throw options.fail;
      return {
        lcpMs: input.strategy === "mobile" ? 2100 : 1200,
        cls: 0.03,
        inp: 180,
        scores: { performance: input.strategy === "mobile" ? 82 : 97 },
        issues: [],
        at: new Date("2026-10-11T12:00:00.000Z"),
      };
    },
  };
}

export interface FakeHub {
  deps: ConnectionDeps;
  vault: MemoryVault;
  social: FakeSocial;
  cms: FakeCms;
  analytics: FakeAnalytics;
  audit: FakeAudit;
}

/** The hub deps over memory repos and a memory vault, every adapter a recording fake. */
export function createFakeHub(
  repos: Repos,
  now: () => Date,
  options: {
    locks?: BotLocks;
    social?: FakeSocial;
    cms?: FakeCms;
    analytics?: FakeAnalytics;
    audit?: FakeAudit;
  } = {},
): FakeHub {
  const social = options.social ?? createFakeSocial();
  const cms = options.cms ?? createFakeCms();
  const analytics = options.analytics ?? createFakeAnalytics();
  const audit = options.audit ?? createFakeAudit();
  const vault = createMemoryVault();
  const providers = createProviderRegistry({
    social: { fake: social, x: social },
    cms: { fake: cms },
    analytics: { google: analytics, fake: analytics },
    audit,
  });
  return {
    deps: {
      repos,
      now,
      locks: options.locks ?? createBotLocks(),
      vault,
      providers,
      stateKey: "test-state-key-0123456789",
    },
    vault,
    social,
    cms,
    analytics,
    audit,
  };
}

export interface SeedConnectionOptions {
  id?: string;
  botId?: string;
  userId?: string;
  provider?: Connection["provider"];
  status?: Connection["status"];
  /** Target ids and kinds of the destinations the row lists, in order. */
  destinations?: {
    target: string;
    kind: Destination["kind"];
    name?: string;
    fields?: Destination["fields"];
  }[];
  expiresAt?: Date;
  /** Skips sealing a token: the row has no secret. */
  noSecret?: boolean;
}

/** A connected row (fake provider, one social account and one blog by default) with its token in the vault. */
export async function seedConnection(
  repos: Repos,
  vault: SecretVault,
  now: Date,
  options: SeedConnectionOptions = {},
): Promise<Connection> {
  const id = options.id ?? "conn-1";
  const provider = options.provider ?? "fake";
  const destinations = (
    options.destinations ?? [
      { target: "account", kind: "social" },
      { target: "blog", kind: "cms", name: "Fake blog", fields: FAKE_CMS_FIELDS },
    ]
  ).map(
    (entry): Destination => ({
      id: destinationId(id, entry.target),
      connectionId: id,
      provider,
      kind: entry.kind,
      name: entry.name ?? `Fake ${entry.target}`,
      ...(entry.fields ? { fields: entry.fields } : {}),
    }),
  );
  const secret = options.noSecret
    ? undefined
    : await vault.put(encodeConnectionToken({ accessToken: "fake-access-token" }), id);
  const connection: Connection = {
    id,
    botId: options.botId ?? "bot-1",
    userId: options.userId ?? "user-1",
    provider,
    kind: "oauth",
    status: options.status ?? "connected",
    scopes: ["fake"],
    ...(secret ? { secretId: secret.id } : {}),
    destinations,
    ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
    lastVerifiedAt: null,
    revokedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  await repos.connections.create(connection);
  return connection;
}

/** A recording job queue; `runAt` is kept so scheduled deliveries can be checked. */
export function createRecordingQueue(): JobQueue & {
  jobs: { name: JobName; payload: JobPayload; runAt?: Date }[];
} {
  const jobs: { name: JobName; payload: JobPayload; runAt?: Date }[] = [];
  return {
    jobs,
    async enqueue(name, payload, runAt) {
      jobs.push({ name, payload, ...(runAt ? { runAt } : {}) });
    },
  };
}
