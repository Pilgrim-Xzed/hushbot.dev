import { createHash } from "node:crypto";
import {
  destinationId,
  MarketingItemSchema,
  splitXThread,
  X_POST_MILLICENTS,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { MarketingItem, Page, StandingGrant } from "../domain.js";
import { DeliveryError, PartialPublishError } from "../errors.js";
import type { JobDeps } from "../jobs.js";
import { dueJobs } from "../jobs.js";
import {
  DELIVERY_STUCK_MS,
  MARKETING_DELIVERY_RESCAN_MS,
  MarketingItemTransitionError,
  nextMarketingScanAt,
  retryMarketingItem,
  wireMarketingItem,
} from "../marketing-items.js";
import { createMemoryRepos } from "../memory.js";
import { seedEntitlement } from "../test-support.js";
import {
  articleSlug,
  DELIVERY_ATTEMPTS_MAX,
  defaultFieldMapping,
  deliveryIdempotencyKey,
  isDeliverable,
  publishDeliverJob,
  socialPosts,
  uniqueArticleSlug,
} from "./publish-deliver.js";
import {
  type createFakeCms,
  createFakeHub,
  createFakeSafeFetch,
  createFakeSocial,
  FAKE_CMS_FIELDS,
  seedConnection,
  testItem,
} from "./test-support.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const SOCIAL = destinationId("conn-1", "account");
const BLOG = destinationId("conn-1", "blog");

async function setup(
  options: {
    social?: ReturnType<typeof createFakeSocial>;
    cms?: ReturnType<typeof createFakeCms>;
  } = {},
) {
  const repos = createMemoryRepos();
  const clock = { now: NOW };
  const now = () => clock.now;
  const { teamId } = await seedEntitlement(repos, "user-1");
  await repos.bots.create({
    id: "bot-1",
    userId: "user-1",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: "space",
    templateSetup: "ready",
    createdAt: NOW,
  });
  const hub = createFakeHub(repos, now, options);
  const connection = await seedConnection(repos, hub.vault, NOW);
  const deps: JobDeps = { repos, now, fetch: createFakeSafeFetch(), connections: hub.deps };
  const page = async (body: string, revision = 1): Promise<Page> => {
    const stored: Page = {
      id: "article",
      teamId,
      spaceId: "space",
      parentId: null,
      title: "Why quiet planning works",
      body,
      position: 0,
      revision,
      updatedBy: "bot",
      createdAt: NOW,
      updatedAt: NOW,
    };
    await repos.pages.create(stored);
    return stored;
  };
  const item = async (overrides: Partial<MarketingItem>) => {
    const row = testItem({
      status: "authorized",
      path: "api",
      destinationId: SOCIAL,
      remoteId: undefined,
      publishedAt: undefined,
      ...overrides,
    });
    await repos.marketingItems.create(row);
    return row;
  };
  const deliver = (itemId = "item-1") => publishDeliverJob(deps, { botId: "bot-1", itemId });
  const stored = (id = "item-1") => repos.marketingItems.findById(id);
  return { repos, hub, connection, deps, clock, page, item, deliver, stored, teamId };
}

describe("publishDeliverJob", () => {
  it("publishes an authorized social item through the connection and records the receipt", async () => {
    const t = await setup();
    await t.item({});
    await t.deliver();
    const key = createHash("sha256").update("item-1").digest("hex");
    expect(deliveryIdempotencyKey("item-1")).toBe(key);
    expect(t.hub.social.calls).toEqual([
      {
        connection: { id: t.connection.secretId },
        text: "We shipped the quiet mode.",
        idempotencyKey: key,
      },
    ]);
    expect(await t.stored()).toMatchObject({
      status: "published",
      remoteId: `fake-${key.slice(0, 12)}`,
      publishedAt: new Date("2026-10-11T12:00:30.000Z"),
      version: 3,
    });
    expect(await t.stored()).not.toHaveProperty("failure");
    // The token never leaves the vault for the ledger.
    expect(JSON.stringify(await t.stored())).not.toContain("fake-access-token");
  });

  it("publishes a card-authorized article live at the CMS, from its page, with the mapped fields", async () => {
    const t = await setup();
    const page = await t.page("# Quiet planning\n\nLong enough to be an article.");
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      blockId: "card",
    });
    await t.deliver();
    expect(t.hub.cms.calls).toEqual([
      {
        connection: { id: t.connection.secretId },
        destination: "blog",
        article: {
          title: "Launch note",
          slug: "launch-note",
          body: "<h1>Quiet planning</h1>\n<p>Long enough to be an article.</p>",
        },
        mapping: { title: "title", slug: "slug", body: "post-body" },
        status: "publish",
        idempotencyKey: deliveryIdempotencyKey("item-1"),
      },
    ]);
    expect(await t.stored()).toMatchObject({
      status: "published",
      remoteId: "post-1",
      url: "https://fake.invalid/launch-note",
      publishedAt: NOW,
    });
  });

  it("numbers the slug when an earlier article of the bot already made it", async () => {
    const t = await setup();
    // testItem() dates items 2026-10-01; the sibling shipped the day before.
    const earlier = new Date("2026-09-30T09:00:00.000Z");
    // A sibling with the same title, shipped before; a social item's title does not count.
    await t.item({
      id: "item-0",
      kind: "article",
      channel: "cms",
      status: "published",
      createdAt: earlier,
      updatedAt: earlier,
    });
    await t.item({
      id: "item-x",
      kind: "post",
      channel: "x",
      status: "published",
      createdAt: earlier,
      updatedAt: earlier,
    });
    await t.item({
      id: "item-1",
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      blockId: "card",
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.article.slug).toBe("launch-note-2");
    expect(await t.stored()).toMatchObject({
      status: "published",
      url: "https://fake.invalid/launch-note-2",
    });
    // A later article with the title does not renumber this one.
    const later = new Date("2026-10-02T09:00:00.000Z");
    await t.item({
      id: "item-9",
      kind: "article",
      channel: "cms",
      status: "published",
      createdAt: later,
      updatedAt: later,
    });
    expect(await uniqueArticleSlug(t.deps, (await t.stored())!)).toBe("launch-note-2");
    expect(await uniqueArticleSlug(t.deps, (await t.stored("item-0"))!)).toBe("launch-note");
    expect(await uniqueArticleSlug(t.deps, (await t.stored("item-9"))!)).toBe("launch-note-3");
  });

  it("publishes a grant item as a CMS draft and records it as draft", async () => {
    const t = await setup();
    const page = await t.page("Draft body.");
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      blockId: undefined,
      grantId: "grant-1",
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.status).toBe("draft");
    expect(await t.stored()).toMatchObject({
      status: "draft",
      remoteId: "post-1",
      url: "https://fake.invalid/launch-note",
    });
  });

  it("publishes an article the owner approved in the Feed live: no card, no grant", async () => {
    const t = await setup();
    const page = await t.page("Approved body.");
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      blockId: undefined,
      approvedAt: NOW,
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.status).toBe("publish");
    expect(await t.stored()).toMatchObject({ status: "published", remoteId: "post-1" });
  });

  it("sends a CMS body as HTML: the title said once, every text escaped", async () => {
    const t = await setup();
    const page = await t.page(
      [
        "# launch   NOTE",
        "",
        "Plans from **nine** dollars <script>alert(1)</script>.",
        "",
        "- [Pricing](https://example.com/pricing)",
        "- [Run me](javascript:alert(1))",
      ].join("\n"),
    );
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      approvedAt: NOW,
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.article.body).toBe(
      [
        "<p>Plans from <strong>nine</strong> dollars &lt;script&gt;alert(1)&lt;/script&gt;.</p>",
        '<ul><li><a href="https://example.com/pricing" rel="noopener">Pricing</a></li><li>Run me</li></ul>',
      ].join("\n"),
    );
  });

  it("posts a long X body as the thread the preview showed, in order", async () => {
    const t = await setup();
    const body = [
      `${"First part, ".repeat(18).trim()}.`,
      `${"Second part, ".repeat(17).trim()}.`,
      `${"Third part, ".repeat(5).trim()}.`,
    ].join("\n\n");
    expect(body.length).toBeGreaterThan(500);
    const [head, ...parts] = splitXThread(body);
    expect(parts.length).toBeGreaterThan(0);
    expect(socialPosts({ channel: "x", body })).toEqual({ text: head, parts });
    await t.item({ body, approvedAt: NOW });
    await t.deliver();
    expect(t.hub.social.calls).toEqual([
      {
        connection: { id: t.connection.secretId },
        text: head,
        parts,
        idempotencyKey: deliveryIdempotencyKey("item-1"),
      },
    ]);
    // LinkedIn takes the body whole.
    expect(socialPosts({ channel: "linkedin", body })).toEqual({ text: body, parts: [] });
  });

  it("keeps a thread's head as the receipt when a later part fails, and never posts it again", async () => {
    const t = await setup();
    const at = new Date("2026-10-11T12:00:05.000Z");
    t.hub.social.publish = async (input) => {
      t.hub.social.calls.push(input);
      throw new PartialPublishError("1700000000000000001", at);
    };
    await t.item({ body: `${"a".repeat(270)}.\n\n${"b".repeat(100)}.` });
    await t.deliver();
    expect(await t.stored()).toMatchObject({
      status: "published",
      remoteId: "1700000000000000001",
      publishedAt: at,
      failure: "provider",
      version: 3,
    });
    // Published: no job and no Try again sends it once more.
    await t.deliver();
    await expect(
      retryMarketingItem(t.deps, { userId: "user-1", botId: "bot-1", id: "item-1", version: 3 }),
    ).rejects.toBeInstanceOf(MarketingItemTransitionError);
    expect(t.hub.social.calls).toHaveLength(1);
    // The connection stays as it was: a broken thread is not a bad token.
    expect((await t.repos.connections.findById("bot-1", "conn-1"))?.status).toBe("connected");
  });

  it("refuses a stale item: its page moved on, or is gone", async () => {
    const t = await setup();
    const page = await t.page("Body v2.", 2);
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
    });
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "stale" });
    await t.item({
      id: "item-2",
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: "gone",
      revision: 1,
    });
    await t.deliver("item-2");
    expect(await t.stored("item-2")).toMatchObject({ status: "stale" });
    // A delivery presumed dead whose page moved on meanwhile ends stale too,
    // never re-sent from a body the owner did not approve.
    await t.item({
      id: "item-3",
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      status: "delivering",
      updatedAt: new Date(NOW.getTime() - DELIVERY_STUCK_MS),
    });
    await t.deliver("item-3");
    expect(await t.stored("item-3")).toMatchObject({ status: "stale" });
    expect(t.hub.cms.calls).toEqual([]);
  });

  it("never re-sends an X post cut off mid-send: it fails, for the owner to check first", async () => {
    const t = await setup();
    await t.item({ status: "delivering", updatedAt: new Date(NOW.getTime() - DELIVERY_STUCK_MS) });
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "failed", failure: "network" });
    expect(t.hub.social.calls).toEqual([]);
  });

  it("delivers an item that names a page without a revision from its own body", async () => {
    const t = await setup();
    const page = await t.page("The page, edited since.", 5);
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      blockId: "card",
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.article.body).toBe("<p>We shipped the quiet mode.</p>");
    expect(await t.stored()).toMatchObject({ status: "published" });
  });

  it("keeps the receipt when the row moved during the provider call", async () => {
    const t = await setup();
    await t.item({});
    // While the post is in flight, a retry of a delivery presumed dead claims the row.
    const original = t.hub.social.publish.bind(t.hub.social);
    t.hub.social.publish = async (input) => {
      const row = await t.stored();
      if (row) await t.repos.marketingItems.update({ ...row, updatedAt: NOW });
      return original(input);
    };
    await t.deliver();
    expect(await t.stored()).toMatchObject({
      status: "published",
      remoteId: `fake-${deliveryIdempotencyKey("item-1").slice(0, 12)}`,
      version: 4,
    });
  });

  it("fails with auth, before any call, when the connection is missing, revoked, expired or pending", async () => {
    const t = await setup();
    await t.item({ destinationId: destinationId("conn-9", "account") });
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "failed", failure: "auth" });
    for (const [id, status] of [
      ["item-2", "revoked"],
      ["item-3", "pending"],
    ] as const) {
      await seedConnection(t.repos, t.hub.vault, NOW, { id: `conn-${status}`, status });
      await t.item({ id, destinationId: destinationId(`conn-${status}`, "account") });
      await t.deliver(id);
      expect(await t.stored(id)).toMatchObject({ status: "failed", failure: "auth" });
    }
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-old",
      expiresAt: new Date(NOW.getTime() - 1),
    });
    await t.item({ id: "item-4", destinationId: destinationId("conn-old", "account") });
    await t.deliver("item-4");
    expect(await t.stored("item-4")).toMatchObject({ status: "failed", failure: "auth" });
    expect(t.hub.social.calls).toEqual([]);
  });

  it("fails with auth when the destination cannot carry the channel, and provider when no adapter can", async () => {
    const t = await setup();
    // A LinkedIn post at the fake account is fine; a cms item at a social account is not.
    await t.item({ kind: "article", channel: "cms", destinationId: SOCIAL });
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "failed", failure: "auth" });
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-li",
      provider: "linkedin",
      destinations: [{ target: "account", kind: "social" }],
    });
    await t.item({
      id: "item-2",
      channel: "linkedin",
      destinationId: destinationId("conn-li", "account"),
    });
    await t.deliver("item-2");
    expect(await t.stored("item-2")).toMatchObject({ status: "failed", failure: "provider" });
  });

  it("fails with auth when no hub is configured at all", async () => {
    const t = await setup();
    await t.item({});
    await publishDeliverJob({ ...t.deps, connections: null }, { botId: "bot-1", itemId: "item-1" });
    expect(await t.stored()).toMatchObject({ status: "failed", failure: "auth" });
  });

  it("records the adapter's fixed reason, never its words, and expires the row on auth", async () => {
    const limited = await setup({
      social: createFakeSocial("fake", { fail: new DeliveryError("rate_limit") }),
    });
    await limited.item({});
    await limited.deliver();
    expect(await limited.stored()).toMatchObject({
      status: "failed",
      failure: "rate_limit",
      version: 3,
    });

    const refused = await setup({
      social: createFakeSocial("fake", { fail: new DeliveryError("auth") }),
    });
    await refused.item({});
    await refused.deliver();
    expect(await refused.stored()).toMatchObject({ status: "failed", failure: "auth" });
    expect((await refused.repos.connections.findById("bot-1", "conn-1"))?.status).toBe("expired");

    const secretive = new Error("401 for token fake-access-token");
    const odd = await setup({ social: createFakeSocial("fake", { fail: secretive }) });
    await odd.item({});
    await odd.deliver();
    expect(await odd.stored()).toMatchObject({ status: "failed", failure: "provider" });
    expect(JSON.stringify(await odd.stored())).not.toContain("fake-access-token");
  });

  it("counts a delivery that broke before the provider call, and fails the item at the third", async () => {
    const t = await setup();
    await t.item({});
    const findById = t.repos.connections.findById.bind(t.repos.connections);
    t.repos.connections.findById = async () => {
      throw new Error("database unavailable at db.internal");
    };
    // Nothing reached the provider: the attempt is counted, and the scan looks again later.
    await t.deliver();
    const first = await t.stored();
    expect(first).toMatchObject({ status: "authorized", deliveryAttempts: 1, version: 2 });
    expect(nextMarketingScanAt(first!)).toEqual(
      new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS),
    );
    t.clock.now = new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS);
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "authorized", deliveryAttempts: 2 });
    t.clock.now = new Date(NOW.getTime() + 2 * MARKETING_DELIVERY_RESCAN_MS);
    await t.deliver();
    const failed = await t.stored();
    expect(DELIVERY_ATTEMPTS_MAX).toBe(3);
    expect(failed).toMatchObject({ status: "failed", failure: "provider", version: 4 });
    expect(failed).not.toHaveProperty("deliveryAttempts");
    expect(JSON.stringify(failed)).not.toContain("db.internal");
    expect(t.hub.social.calls).toEqual([]);
    // Try again starts the count afresh, and with the read back the post goes out.
    const retried = await retryMarketingItem(t.deps, {
      userId: "user-1",
      botId: "bot-1",
      id: "item-1",
      version: 4,
    });
    expect(retried).not.toHaveProperty("deliveryAttempts");
    t.repos.connections.findById = findById;
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "published" });
    expect(t.hub.social.calls).toHaveLength(1);
  });

  it("counts a broken retry of a delivery presumed dead, and looks again an hour on", async () => {
    const t = await setup();
    const quiet = new Date(NOW.getTime() - DELIVERY_STUCK_MS);
    // An article: a CMS finds its post by slug, so a quiet one is retried.
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      status: "delivering",
      updatedAt: quiet,
    });
    t.repos.connections.findById = async () => {
      throw new Error("database unavailable");
    };
    await t.deliver();
    const stored = await t.stored();
    expect(stored).toMatchObject({ status: "delivering", deliveryAttempts: 1, updatedAt: NOW });
    expect(nextMarketingScanAt(stored!)).toEqual(new Date(NOW.getTime() + DELIVERY_STUCK_MS));
    expect(t.hub.cms.calls).toEqual([]);
  });

  it("waits out the rescan after a broken delivery even when its time has passed", async () => {
    const t = await setup();
    await t.item({ scheduledFor: new Date(NOW.getTime() - 60_000) });
    t.repos.connections.findById = async () => {
      throw new Error("database unavailable");
    };
    await t.deliver();
    const stored = await t.stored();
    expect(stored).toMatchObject({ status: "authorized", deliveryAttempts: 1 });
    // Its time is behind it: without the wait, the next scan would try again at once.
    expect(nextMarketingScanAt(stored!)).toEqual(
      new Date(NOW.getTime() + MARKETING_DELIVERY_RESCAN_MS),
    );
    // A time still ahead of the wait is kept.
    const later = new Date(NOW.getTime() + 2 * MARKETING_DELIVERY_RESCAN_MS);
    expect(nextMarketingScanAt({ ...stored!, scheduledFor: later })).toEqual(later);
  });

  it("touches nothing that is not an authorized api item due now", async () => {
    const t = await setup();
    await t.item({ id: "handoff", path: "handoff", status: "waiting", destinationId: undefined });
    await t.item({ id: "browser", path: "browser", destinationId: undefined });
    await t.item({ id: "later", scheduledFor: new Date(NOW.getTime() + 60_000) });
    await t.item({ id: "done", status: "published", remoteId: "1" });
    await t.item({
      id: "busy",
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      status: "delivering",
      updatedAt: NOW,
    });
    for (const id of ["handoff", "browser", "later", "done", "busy", "missing"])
      await t.deliver(id);
    await publishDeliverJob(t.deps, { botId: "bot-2", itemId: "item-1" });
    expect(t.hub.social.calls).toEqual([]);
    expect(t.hub.cms.calls).toEqual([]);
    for (const id of ["handoff", "browser", "later", "done", "busy"]) {
      expect((await t.stored(id))?.version).toBe(1);
    }
    // An article that went quiet for an hour is tried again under the same key.
    t.clock.now = new Date(NOW.getTime() + DELIVERY_STUCK_MS);
    expect(
      isDeliverable(
        testItem({ status: "delivering", path: "api", destinationId: SOCIAL, updatedAt: NOW }),
        t.clock.now,
      ),
    ).toBe(true);
    await t.deliver("busy");
    expect(t.hub.cms.calls.map((call) => call.idempotencyKey)).toEqual([
      deliveryIdempotencyKey("busy"),
    ]);
    expect(await t.stored("busy")).toMatchObject({ status: "published" });
  });

  it("delivers once when the same job runs twice", async () => {
    const t = await setup();
    await t.item({});
    await Promise.all([t.deliver(), t.deliver()]);
    expect(t.hub.social.calls).toHaveLength(1);
    expect(await t.stored()).toMatchObject({ status: "published" });
  });

  it("maps article parts onto the destination's fields by common ids, and slugs titles", () => {
    expect(defaultFieldMapping(FAKE_CMS_FIELDS)).toEqual({
      title: "title",
      slug: "slug",
      body: "post-body",
    });
    expect(
      defaultFieldMapping([
        { id: "Name", type: "PlainText" },
        { id: "excerpt", type: "PlainText" },
        { id: "main-image", type: "Image" },
      ]),
    ).toEqual({ title: "Name", summary: "excerpt", image: "main-image" });
    expect(defaultFieldMapping(undefined)).toEqual({});
    expect(articleSlug("  Why Quiet Planning Works: a Guide!  ")).toBe(
      "why-quiet-planning-works-a-guide",
    );
    expect(articleSlug("Café déjà vu")).toBe("cafe-deja-vu");
    expect(articleSlug("???")).toBe("article");
    expect(articleSlug("x".repeat(200))).toHaveLength(80);
  });
});

describe("autopilot delivery", () => {
  const DAY = 86_400_000;
  const HOUR = 3_600_000;

  /** A live mandate of the scope at the destination, under which the bot's items go out. */
  function mandate(over: Partial<StandingGrant> = {}): StandingGrant {
    return {
      id: "mandate-x",
      botId: "bot-1",
      scope: "x_posts",
      destinationId: SOCIAL,
      cap: 2,
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      createdAt: NOW,
      revokedAt: null,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      ...over,
    };
  }

  const articleMandate = (over: Partial<StandingGrant> = {}) =>
    mandate({
      id: "mandate-cms",
      scope: "cms_publish",
      destinationId: BLOG,
      cap: 1,
      holdMinutes: 240,
      minGapMinutes: 720,
      feeCapMillicents: undefined,
      ...over,
    });

  /** An autopilot item due now under the mandate. */
  const queued = (over: Partial<MarketingItem> = {}): Partial<MarketingItem> => ({
    status: "scheduled",
    grantId: "mandate-x",
    scheduledFor: NOW,
    proposedHash: "b".repeat(64),
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });

  async function auto(options: Parameters<typeof setup>[0] = {}) {
    const t = await setup(options);
    await t.repos.standingGrants.create(mandate());
    return t;
  }

  it("sends a scheduled X thread at its time, with its reply ids and what it cost", async () => {
    const t = await auto();
    const body = [
      `${"First part, ".repeat(18).trim()}.`,
      `${"Second part, ".repeat(17).trim()}.`,
    ].join("\n\n");
    const [, ...parts] = splitXThread(body);
    await t.item(queued({ body }));
    // Early: nothing happens before its time.
    t.clock.now = new Date(NOW.getTime() - 1000);
    await t.deliver();
    expect(t.hub.social.calls).toHaveLength(0);
    t.clock.now = NOW;
    await t.deliver();
    const sent = await t.stored();
    expect(sent).toMatchObject({
      status: "published",
      grantId: "mandate-x",
      chargedMillicents: X_POST_MILLICENTS * (parts.length + 1),
    });
    expect(sent?.remoteParts).toHaveLength(parts.length);
    expect(sent?.remoteParts?.every((id) => /^\d+$/.test(id))).toBe(true);
    expect(sent?.approvedAt).toBeUndefined();
    expect(MarketingItemSchema.safeParse(wireMarketingItem(sent!)).success).toBe(true);
  });

  it("keeps a broken thread's sent replies and charges only what went out", async () => {
    const t = await auto();
    t.hub.social.publish = async (input) => {
      t.hub.social.calls.push(input);
      throw new PartialPublishError("1700000000000000001", NOW, ["1700000000000000002"]);
    };
    const body = Array.from(
      { length: 3 },
      (_, i) => `${String.fromCharCode(97 + i).repeat(270)}.`,
    ).join("\n\n");
    expect(splitXThread(body)).toHaveLength(3);
    await t.item(queued({ body }));
    await t.deliver();
    expect(await t.stored()).toMatchObject({
      status: "published",
      failure: "provider",
      remoteId: "1700000000000000001",
      remoteParts: ["1700000000000000002"],
      chargedMillicents: 2 * X_POST_MILLICENTS,
    });
    // A broken thread is a receipt: no breaker.
    expect((await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pausedAt).toBeUndefined();
  });

  it("reads a receipt naming fewer replies than the thread as a broken thread", async () => {
    const t = await auto();
    t.hub.social.publish = async (input) => {
      t.hub.social.calls.push(input);
      return { remoteId: "1700000000000000001", at: NOW, parts: ["1700000000000000002"] };
    };
    const body = Array.from(
      { length: 3 },
      (_, i) => `${String.fromCharCode(97 + i).repeat(270)}.`,
    ).join("\n\n");
    await t.item(queued({ body }));
    await t.deliver();
    expect(await t.stored()).toMatchObject({
      status: "published",
      failure: "provider",
      remoteParts: ["1700000000000000002"],
      chargedMillicents: 2 * X_POST_MILLICENTS,
    });
    expect((await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pausedAt).toBeUndefined();
  });

  it("publishes a cms_publish article live and a cms_drafts one as a draft", async () => {
    for (const [scope, status, sent] of [
      ["cms_publish", "publish", "published"],
      ["cms_drafts", "draft", "draft"],
    ] as const) {
      const t = await setup();
      const page = await t.page("Body of the article.");
      await t.repos.standingGrants.create(
        articleMandate({
          scope,
          ...(scope === "cms_drafts"
            ? { holdMinutes: undefined, minGapMinutes: undefined, consentVersion: undefined }
            : {}),
        }),
      );
      await t.item({
        kind: "article",
        channel: "cms",
        destinationId: BLOG,
        pageId: page.id,
        revision: 1,
        grantId: "mandate-cms",
        ...(scope === "cms_publish" ? queued({ grantId: "mandate-cms" }) : {}),
      });
      await t.deliver();
      expect(t.hub.cms.calls[0]?.status, scope).toBe(status);
      expect((await t.stored())?.status, scope).toBe(sent);
    }
  });

  it("sends a live article without the page's post drafts, ending with the AI line when on (X3)", async () => {
    const body = [
      "# Why quiet planning works",
      "",
      "Plans that fit the week.",
      "",
      '```post channel="x" title="Teaser"',
      "Quiet planning, out now.",
      "```",
      "",
      "Start with one list.",
    ].join("\n");
    const html = "<p>Plans that fit the week.</p>\n<p>Start with one list.</p>";
    for (const discloseAi of [false, true]) {
      const t = await setup();
      const page = await t.page(body);
      await t.repos.standingGrants.create(articleMandate());
      await t.repos.marketingAutopilot.save(
        {
          botId: "bot-1",
          pausedAt: null,
          workPausedAt: null,
          quietFrom: 1260,
          quietTo: 480,
          discloseAi,
          version: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
        null,
      );
      await t.item({
        kind: "article",
        channel: "cms",
        title: "Why quiet planning works",
        destinationId: BLOG,
        pageId: page.id,
        revision: 1,
        ...queued({ grantId: "mandate-cms" }),
      });
      await t.deliver();
      const sent = t.hub.cms.calls[0]?.article.body;
      expect(sent).not.toContain("Teaser");
      expect(sent).not.toContain("out now");
      expect(sent).toBe(discloseAi ? `${html}\n<p><em>Drafted with AI.</em></p>` : html);
    }
    // A drafts grant's article never carries the line.
    const t = await setup();
    const page = await t.page(body);
    await t.repos.marketingAutopilot.save(
      {
        botId: "bot-1",
        pausedAt: null,
        workPausedAt: null,
        quietFrom: 0,
        quietTo: 0,
        discloseAi: true,
        version: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      null,
    );
    await t.item({
      kind: "article",
      channel: "cms",
      destinationId: BLOG,
      pageId: page.id,
      revision: 1,
      grantId: "grant-1",
    });
    await t.deliver();
    expect(t.hub.cms.calls[0]?.article.body).not.toContain("Drafted with AI.");
  });

  it("hands an item back, never calling the provider, when paused, revoked, over fees or disconnected", async () => {
    const cases: [
      string,
      (t: Awaited<ReturnType<typeof setup>>) => Promise<void>,
      Partial<MarketingItem>,
      string | null,
    ][] = [
      [
        "bot paused",
        async (t) => {
          await t.repos.marketingAutopilot.save(
            {
              botId: "bot-1",
              pausedAt: NOW,
              workPausedAt: null,
              quietFrom: 1260,
              quietTo: 480,
              discloseAi: false,
              version: 0,
              createdAt: NOW,
              updatedAt: NOW,
            },
            null,
          );
        },
        { needs: "paused" },
        null,
      ],
      [
        "revoked",
        async (t) => {
          await t.repos.standingGrants.revoke("bot-1", "mandate-x", NOW);
        },
        {},
        null,
      ],
      [
        "mandate paused",
        async (t) => {
          await t.repos.standingGrants.pause("bot-1", "mandate-x", NOW, "refused");
        },
        { needs: "paused" },
        "refused",
      ],
      [
        "fees used",
        async (t) => {
          await t.repos.marketingItems.create(
            testItem({
              id: "spent",
              grantId: "mandate-x",
              chargedMillicents: 499_000,
              publishedAt: NOW,
            }),
          );
        },
        { needs: "budget" },
        "spend",
      ],
      [
        "disconnected",
        async (t) => {
          await t.repos.connections.update({ ...t.connection, status: "expired" });
        },
        {},
        "reconnect",
      ],
    ];
    for (const [name, arrange, returned, reason] of cases) {
      const t = await auto();
      await t.item(queued());
      await arrange(t);
      await t.deliver();
      const row = await t.stored();
      expect(t.hub.social.calls, name).toHaveLength(0);
      expect(row, name).toMatchObject({ status: "proposed", grantId: "mandate-x", ...returned });
      expect(row?.scheduledFor, name).toBeUndefined();
      if (!("needs" in returned)) expect(row?.needs, name).toBeUndefined();
      expect(
        (await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pauseReason ?? null,
        name,
      ).toBe(reason);
    }
  });

  it("sends right at the fee limit: its own reservation is never counted twice", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ feeCapMillicents: 100_000 }));
    // Spent up to one plain post below the limit, a day ago.
    await t.repos.marketingItems.create(
      testItem({
        id: "spent",
        grantId: "mandate-x",
        chargedMillicents: 100_000 - X_POST_MILLICENTS,
        publishedAt: new Date(NOW.getTime() - DAY),
      }),
    );
    await t.item(queued());
    await t.deliver();
    expect(await t.stored()).toMatchObject({
      status: "published",
      chargedMillicents: X_POST_MILLICENTS,
    });
    expect((await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pausedAt).toBeUndefined();
  });

  it("hands back an item whose grant is another destination's or another scope's", async () => {
    const elsewhere = destinationId("conn-1", "other");
    for (const [name, grant] of [
      ["another destination", mandate({ id: "mandate-y", destinationId: elsewhere })],
      ["another scope", articleMandate({ id: "mandate-y", destinationId: SOCIAL })],
    ] as const) {
      const t = await auto();
      await t.repos.standingGrants.create(grant);
      await t.item(queued({ grantId: "mandate-y" }));
      await t.deliver();
      expect(t.hub.social.calls, name).toHaveLength(0);
      const row = await t.stored();
      expect(row, name).toMatchObject({ status: "proposed", grantId: "mandate-y" });
      expect(row?.needs, name).toBeUndefined();
    }
  });

  it("moves a send that falls in quiet hours or too close to another, and misses one past its expiry", async () => {
    const t = await auto();
    await t.item(queued({ id: "item-1" }));
    await t.item(queued({ id: "item-2", scheduledFor: new Date(NOW.getTime() - HOUR) }));
    // item-2 went first an hour ago: item-1 waits out the gap.
    await t.repos.marketingItems.update({
      ...(await t.stored("item-2"))!,
      status: "published",
      publishedAt: new Date(NOW.getTime() - HOUR),
    });
    await t.deliver("item-1");
    expect(t.hub.social.calls).toHaveLength(0);
    expect(await t.stored("item-1")).toMatchObject({
      status: "scheduled",
      scheduledFor: new Date(NOW.getTime() + 2 * HOUR),
    });
    // Late after downtime into the night: moved to the end of quiet hours (8:00 UTC).
    const u = await auto();
    u.clock.now = new Date("2026-10-11T22:00:00.000Z");
    await u.item(queued({ scheduledFor: new Date("2026-10-11T20:00:00.000Z") }));
    await u.deliver();
    expect(await u.stored()).toMatchObject({
      status: "scheduled",
      scheduledFor: new Date("2026-10-12T08:00:00.000Z"),
    });
    // Its last moment passed: back to the owner as missed.
    u.clock.now = new Date(NOW.getTime() + 3 * DAY + HOUR);
    const row = await u.stored();
    await u.repos.marketingItems.update({ ...row!, scheduledFor: u.clock.now });
    await u.deliver();
    expect(await u.stored()).toMatchObject({ status: "proposed", needs: "missed" });
  });

  it("fails a scheduled item a prepare refused, without throwing, and trips after two in a row", async () => {
    const t = await setup();
    const ghost = await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-ghost",
      provider: "ghost",
      destinations: [{ target: "blog", kind: "cms", name: "Example blog" }],
    });
    const dest = destinationId(ghost.id, "blog");
    await t.repos.standingGrants.create(articleMandate({ destinationId: dest }));
    const article = { kind: "article" as const, channel: "cms" as const, destinationId: dest };
    await t.item({ ...queued({ grantId: "mandate-cms" }), ...article });
    await t.deliver();
    expect(await t.stored()).toMatchObject({ status: "failed", failure: "provider" });
    expect(
      (await t.repos.standingGrants.findById("bot-1", "mandate-cms"))?.pausedAt,
    ).toBeUndefined();
    // A failed send takes no slot: the next goes an hour on.
    t.clock.now = new Date(NOW.getTime() + HOUR);
    await t.item({
      ...queued({ id: "item-2", grantId: "mandate-cms", scheduledFor: t.clock.now }),
      ...article,
    });
    await t.deliver("item-2");
    expect(await t.stored("item-2")).toMatchObject({ status: "failed" });
    expect(await t.repos.standingGrants.findById("bot-1", "mandate-cms")).toMatchObject({
      pauseReason: "failures",
    });
  });

  it("trips reconnect, rate_limit and refused on the provider's answer; a stuck send counts as a failure", async () => {
    for (const [reason, tripped] of [
      ["auth", "reconnect"],
      ["rate_limit", "rate_limit"],
      ["provider", "refused"],
    ] as const) {
      const t = await auto({
        social: createFakeSocial("fake", { fail: new DeliveryError(reason) }),
      });
      const waiting = testItem({
        id: "next",
        status: "scheduled",
        path: "api",
        destinationId: SOCIAL,
        grantId: "mandate-x",
        scheduledFor: new Date(NOW.getTime() + DAY),
        remoteId: undefined,
        publishedAt: undefined,
      });
      await t.repos.marketingItems.create(waiting);
      await t.item(queued());
      await t.deliver();
      expect(await t.stored(), reason).toMatchObject({ status: "failed", failure: reason });
      expect(
        (await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pauseReason,
        reason,
      ).toBe(tripped);
      expect(await t.stored("next"), reason).toMatchObject({ status: "proposed", needs: "paused" });
    }
    // Two stuck sends in a row: X can't say whether they went, so both fail, then X pauses.
    const t = await auto();
    for (const id of ["item-1", "item-2"]) {
      await t.item(
        queued({ id, status: "delivering", updatedAt: new Date(NOW.getTime() - 2 * HOUR) }),
      );
      await t.deliver(id);
    }
    expect(await t.stored("item-2")).toMatchObject({ status: "failed", failure: "network" });
    expect((await t.repos.standingGrants.findById("bot-1", "mandate-x"))?.pauseReason).toBe(
      "failures",
    );
    // The owner's own sends never trip a breaker.
    const u = await auto({
      social: createFakeSocial("fake", { fail: new DeliveryError("provider") }),
    });
    await u.item({ grantId: "mandate-x", approvedAt: NOW });
    await u.deliver();
    expect((await u.repos.standingGrants.findById("bot-1", "mandate-x"))?.pausedAt).toBeUndefined();
  });

  it("is found by the scan after a restart and posts once however often the job runs", async () => {
    const t = await auto();
    await t.item(queued({ scheduledFor: new Date(NOW.getTime() + HOUR) }));
    expect(nextMarketingScanAt((await t.stored())!)).toEqual(new Date(NOW.getTime() + HOUR));
    expect(await t.repos.marketingItems.listDue(NOW)).toEqual([]);
    t.clock.now = new Date(NOW.getTime() + HOUR);
    const due = await t.repos.marketingItems.listDue(t.clock.now);
    expect(dueJobs(due, t.clock.now)).toEqual([
      { name: "publish.deliver", payload: { botId: "bot-1", itemId: "item-1" } },
    ]);
    await Promise.all([t.deliver(), t.deliver()]);
    await t.deliver();
    expect(t.hub.social.calls).toHaveLength(1);
    expect(await t.stored()).toMatchObject({ status: "published" });
  });

  it("changes nothing without a connections hub", async () => {
    const t = await auto();
    const row = await t.item(queued());
    await publishDeliverJob({ ...t.deps, connections: null }, { botId: "bot-1", itemId: "item-1" });
    expect(await t.stored()).toEqual(row);
  });
});
