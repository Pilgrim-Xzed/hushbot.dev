import type { MarketingBlock } from "@hush/contracts";
import {
  AUTOPILOT_SCOPES,
  AutopilotViewSchema,
  destinationId,
  MarketingItemSchema,
  SCHEDULE_OPTION_DEFAULTS,
  X_POST_MILLICENTS,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { Route } from "./autopilot.js";
import {
  allowAutopilot,
  autopilotLockKey,
  autopilotSettings,
  autopilotView,
  checkAtSend,
  covers,
  endMandate,
  pauseAutopilot,
  regateReturned,
  resumeAutopilot,
  returnQueued,
  routeProposal,
  setAutopilot,
  tripMandate,
  tripOnFailure,
  tripOnRemoved,
  tripOnStop,
  turnOffAutopilot,
} from "./autopilot-service.js";
import { BotNotFoundError } from "./chat.js";
import type { MarketingItem, Schedule, StandingGrant } from "./domain.js";
import { MandateRefusedError, MarketingAutopilotConflictError } from "./errors.js";
import { createBotEvents } from "./events.js";
import { createProviderRegistry } from "./integrations/index.js";
import { measureItemJob } from "./jobs/measure-item.js";
import { publishDeliverJob } from "./jobs/publish-deliver.js";
import {
  createFakeHub,
  createFakeSafeFetch,
  createRecordingQueue,
  seedConnection,
} from "./jobs/test-support.js";
import type { JobDeps } from "./jobs.js";
import { createBotLocks } from "./locks.js";
import {
  approveMarketingItem,
  editMarketingItem,
  listStandingGrants,
  marketingBodyHash,
  stopMarketingItem,
  takeDownMarketingItem,
  wireMarketingItem,
} from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";

const NY = "America/New_York";
/** Monday 12 October 2026, 12:00 PM in New York. */
const NOW = new Date("2026-10-12T16:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const owner = { userId: "owner", botId: "bot" };
const SOCIAL = destinationId("conn-1", "account");
const BLOG = destinationId("conn-1", "blog");
const at = (iso: string) => new Date(iso);

async function setup(options: { hub?: boolean; skills?: boolean; zone?: string | null } = {}) {
  const repos = createMemoryRepos();
  await repos.bots.create({
    id: "bot",
    userId: "owner",
    name: "CMO",
    description: "",
    character: "hush",
    templateId: "cmo",
    templateSpaceId: "space",
    templateSetup: "ready",
    createdAt: NOW,
  });
  const clock = { now: NOW };
  const now = () => clock.now;
  const locks = createBotLocks();
  const hub = createFakeHub(repos, now, { locks });
  const connection = await seedConnection(repos, hub.vault, NOW, {
    botId: "bot",
    userId: "owner",
  });
  if (options.skills !== false) {
    for (const skillId of ["x", "articles"] as const) {
      await repos.skills.upsert({
        botId: "bot",
        skillId,
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
  }
  if (options.zone !== null) await repos.schedules.create(slot({ timeZone: options.zone ?? NY }));
  const queue = createRecordingQueue();
  const deps = {
    repos,
    now,
    locks,
    connections: options.hub === false ? null : hub.deps,
    jobs: queue,
  };
  const jobDeps: JobDeps = { repos, now, fetch: createFakeSafeFetch(), connections: hub.deps };
  const events = createBotEvents(repos.events, repos.bots);
  const stored = async (id: string) => (await repos.marketingItems.findById(id)) as MarketingItem;
  const grant = async (id: string) =>
    (await repos.standingGrants.findById("bot", id)) as StandingGrant;
  return { repos, clock, deps, hub, connection, queue, jobDeps, events, stored, grant };
}

function slot(over: Partial<Schedule> = {}): Schedule {
  return {
    id: "slot-social",
    botId: "bot",
    instruction: "Run the social slot.",
    days: ["mon", "tue", "wed", "thu", "fri"],
    time: "09:00",
    timeZone: NY,
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    ...SCHEDULE_OPTION_DEFAULTS,
    slot: "social",
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function mandate(over: Partial<StandingGrant> = {}): StandingGrant {
  return {
    id: "mandate-x",
    botId: "bot",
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

const articles = (over: Partial<StandingGrant> = {}) =>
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

let serial = 0;
function post(over: Partial<MarketingItem> = {}): MarketingItem {
  serial += 1;
  const body = over.body ?? `Tide tables you can read at a glance, note ${serial}.`;
  return {
    id: `item-${serial}`,
    botId: "bot",
    kind: "post",
    channel: "x",
    status: "proposed",
    path: "api",
    destinationId: SOCIAL,
    title: "Launch note",
    body,
    bodyHash: marketingBodyHash(body),
    proposedHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

/** The owner's own earlier post on X, sent the day before: the first-post rule is met. */
const ownerPost = () =>
  post({ status: "published", approvedAt: NOW, publishedAt: new Date(NOW.getTime() - DAY) });

/** What proposeItem does with a route: the row it creates, or the refusal. */
async function propose(
  t: Awaited<ReturnType<typeof setup>>,
  draft: MarketingItem,
  options: { criticPassed?: boolean; competitors?: string[] } = {},
): Promise<{ route: Route; item?: MarketingItem }> {
  const route = await routeProposal(t.deps, {
    bot: { id: "bot", userId: "owner" },
    draft,
    criticPassed: options.criticPassed ?? true,
    competitors: options.competitors ?? [],
  });
  if (route.kind === "refuse") return { route };
  const item: MarketingItem =
    route.kind === "auto"
      ? { ...draft, status: "scheduled", grantId: route.grant.id, scheduledFor: route.scheduledFor }
      : { ...draft, ...(route.needs ? { needs: route.needs } : {}) };
  await t.repos.marketingItems.create(item);
  return { route, item };
}

const allowX = {
  ...owner,
  consentVersion: 1 as const,
  mandates: [
    {
      scope: "x_posts" as const,
      destinationId: SOCIAL,
      cap: 2,
      holdMinutes: 120,
      feeCapMillicents: 500_000,
    },
  ],
};

describe("autopilot view", () => {
  it("reads the defaults before any row, one row per channel in the plan, in the slots' zone", async () => {
    const bare = await setup({ skills: false, zone: null });
    const empty = await autopilotView(bare.deps, owner);
    expect(AutopilotViewSchema.parse(empty)).toEqual(empty);
    expect(empty).toEqual({
      settings: { quietFrom: 1260, quietTo: 480, timeZone: "UTC", discloseAi: false, version: 0 },
      rows: [],
      blocked: [],
      work: { enabledSchedules: 0, nextRunAt: null, setupPending: false },
    });
    const t = await setup();
    const view = await autopilotView(t.deps, owner);
    expect(AutopilotViewSchema.parse(view)).toEqual(view);
    expect(view.settings.timeZone).toBe(NY);
    expect(view.rows.map((row) => row.scope)).toEqual([...AUTOPILOT_SCOPES]);
    expect(view.rows.every((row) => row.state === "off" && row.firstPostNeeded)).toBe(true);
    expect(view.rows[0]?.destinations).toEqual([
      { id: SOCIAL, name: "Fake account", connectedAt: NOW.toISOString() },
    ]);
    expect(view.rows[1]?.destinations).toEqual([
      { id: BLOG, name: "Fake blog", connectedAt: NOW.toISOString() },
    ]);
    await t.repos.marketingItems.create(post({ status: "published", approvedAt: NOW }));
    const after = await autopilotView(t.deps, owner);
    expect(after.rows.find((row) => row.scope === "x_posts")?.firstPostNeeded).toBe(false);
    expect(after.rows.find((row) => row.scope === "cms_publish")?.firstPostNeeded).toBe(true);
  });

  it("reports actual recurring work without a publishing mandate and ignores disabled schedules", async () => {
    const t = await setup({ zone: null, skills: false });
    await t.repos.schedules.create(slot({ nextRunAt: at("2026-10-13T13:00:00.000Z") }));
    await t.repos.schedules.create(
      slot({ id: "seo-work", slot: "seo", nextRunAt: at("2026-10-13T09:00:00.000Z") }),
    );
    await t.repos.schedules.create(
      slot({ id: "disabled-work", enabled: false, nextRunAt: at("2026-10-12T17:00:00.000Z") }),
    );
    const view = await autopilotView(t.deps, owner);
    expect(view.rows).toEqual([]);
    expect(view.work).toEqual({
      enabledSchedules: 2,
      nextRunAt: "2026-10-13T09:00:00.000Z",
      setupPending: false,
    });
    const paused = await pauseAutopilot(t.deps, { ...owner, work: "all" });
    expect(paused.work).toEqual({ enabledSchedules: 2, nextRunAt: null, setupPending: false });
    expect(await t.repos.standingGrants.listByBot(owner.botId)).toEqual([]);
  });

  it.each(["automatic", "once"] as const)(
    "does not restart setup when a %s plan has no enabled schedules",
    async (mode) => {
      const t = await setup({ zone: null, skills: false });
      await t.repos.messages.append(owner.botId, (seq) => ({
        id: "initial-choice",
        botId: owner.botId,
        seq,
        role: "user",
        blocks: [{ kind: "text", text: "Set up this product", cmoSetupIntent: "autopilot" }],
        createdAt: NOW,
      }));
      expect((await autopilotView(t.deps, owner)).work?.setupPending).toBe(true);
      const plan: MarketingBlock = {
        kind: "marketing",
        id: "saved-plan",
        version: 1,
        card: {
          type: "plan",
          objective: "Explain the fictional product",
          channels: [{ id: "x", label: "X", rationale: "Existing audience", deliverable: "Draft" }],
          metric: "Qualified replies",
          budget: "No spend",
        },
      };
      if (mode === "automatic") {
        plan.auto = {
          by: "autopilot",
          at: NOW.toISOString(),
          page: { spaceId: "space", pageId: "campaign", revision: 2 },
          workMode: "recurring",
        };
        await t.repos.schedules.create(slot({ enabled: false }));
      } else {
        plan.response = {
          version: plan.version,
          action: "confirm",
          snapshot: plan.card,
          workMode: "once",
        };
      }
      await t.repos.messages.append(owner.botId, (seq) => ({
        id: "completed-setup",
        botId: owner.botId,
        seq,
        role: "bot",
        blocks: [plan],
        createdAt: NOW,
      }));
      const schedules = await t.repos.schedules.listByBot(owner.botId);
      expect((await autopilotView(t.deps, owner)).work).toEqual({
        enabledSchedules: 0,
        nextRunAt: null,
        setupPending: false,
      });
      expect(await t.repos.schedules.listByBot(owner.botId)).toEqual(schedules);
    },
  );

  it("is the owner's only", async () => {
    const t = await setup();
    await expect(autopilotView(t.deps, { userId: "other", botId: "bot" })).rejects.toThrow(
      BotNotFoundError,
    );
    await expect(pauseAutopilot(t.deps, { userId: "other", botId: "bot" })).rejects.toThrow(
      BotNotFoundError,
    );
    expect(await t.repos.marketingAutopilot.find("bot")).toBeNull();
  });

  it("reads each row's state: on, paused, reconnect, ended and off", async () => {
    const t = await setup();
    const row = async () =>
      (await autopilotView(t.deps, owner)).rows.find((each) => each.scope === "x_posts");
    await t.repos.standingGrants.create(mandate());
    expect(await row()).toMatchObject({ state: "on", mandate: { id: "mandate-x", cap: 2 } });
    await t.repos.standingGrants.pause("bot", "mandate-x", NOW, "refused");
    expect(await row()).toMatchObject({
      state: "paused",
      mandate: { pausedAt: NOW.toISOString(), pauseReason: "refused" },
    });
    await t.repos.standingGrants.pause("bot", "mandate-x", null, null);
    await pauseAutopilot(t.deps, owner);
    expect((await row())?.state).toBe("paused");
    await resumeAutopilot(t.deps, owner);
    await t.repos.connections.update({ ...t.connection, status: "expired" });
    expect((await row())?.state).toBe("reconnect");
    // An expired mandate reads "ended" for a week, then the row is off.
    await t.repos.standingGrants.revoke("bot", "mandate-x", NOW);
    expect(await row()).toMatchObject({ state: "off" });
    expect(await row()).not.toHaveProperty("mandate");
    await t.repos.standingGrants.create(
      mandate({
        id: "old",
        createdAt: new Date(NOW.getTime() - 31 * DAY),
        expiresAt: new Date(NOW.getTime() - DAY),
      }),
    );
    expect(await row()).toMatchObject({ state: "ended", mandate: { id: "old" } });
    t.clock.now = new Date(NOW.getTime() + 7 * DAY);
    expect((await row())?.state).toBe("off");
    // Three Stops end one with "stops", shown as ended for a week.
    await t.repos.standingGrants.create(
      mandate({
        id: "stopped",
        createdAt: t.clock.now,
        expiresAt: new Date(t.clock.now.getTime() + 30 * DAY),
      }),
    );
    await t.repos.standingGrants.revoke("bot", "stopped", t.clock.now, "stops");
    expect(await row()).toMatchObject({
      state: "ended",
      mandate: { id: "stopped", pauseReason: "stops" },
    });
  });

  it("counts today's sends, the queue, fees, the month and the owner's streak", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const sent = (over: Partial<MarketingItem>) =>
      t.repos.marketingItems.create(
        post({ status: "published", grantId: "mandate-x", chargedMillicents: 1_500, ...over }),
      );
    // 9:00 AM New York today, and 11:00 PM yesterday: one sent today.
    await sent({ publishedAt: at("2026-10-12T13:00:00.000Z") });
    await sent({ publishedAt: at("2026-10-12T03:00:00.000Z"), status: "removed" });
    await t.repos.marketingItems.create(
      post({
        status: "scheduled",
        grantId: "mandate-x",
        scheduledFor: at("2026-10-12T20:00:00.000Z"),
      }),
    );
    await t.repos.marketingItems.create(
      post({
        status: "scheduled",
        grantId: "mandate-x",
        scheduledFor: at("2026-10-12T18:00:00.000Z"),
      }),
    );
    // The owner's approvals, newest first: two unedited, then an edited one.
    const approved = (minutes: number, edited = false) =>
      post({
        status: "published",
        approvedAt: new Date(NOW.getTime() - minutes * MINUTE),
        publishedAt: new Date(NOW.getTime() - minutes * MINUTE),
        ...(edited ? { proposedHash: "f".repeat(64) } : {}),
      });
    await t.repos.marketingItems.create(approved(10));
    await t.repos.marketingItems.create(approved(20));
    await t.repos.marketingItems.create(approved(30, true));
    await t.repos.marketingItems.create(approved(40));
    const row = (await autopilotView(t.deps, owner)).rows[0];
    expect(row).toMatchObject({
      scope: "x_posts",
      state: "on",
      // Its own sends and the owner's at the destination share the day's cap.
      sentToday: 5,
      queued: 2,
      nextAt: "2026-10-12T18:00:00.000Z",
      spentMillicents: 2 * 1_500 + 2 * X_POST_MILLICENTS,
      sent30d: 2,
      removed30d: 1,
      firstPostNeeded: false,
      streak: 2,
    });
    expect((await autopilotView(t.deps, owner)).rows[1]).not.toHaveProperty("spentMillicents");
  });

  it("lists slot runs blocked in the last day, and at most 100 destinations", async () => {
    const t = await setup();
    const hourAgo = new Date(NOW.getTime() - HOUR);
    await t.repos.schedules.update(slot({ lastOutcome: "human_check", lastRunAt: hourAgo }));
    await t.repos.schedules.create(
      slot({ id: "slot-measure", slot: "measure", lastOutcome: "needs_plan", lastRunAt: hourAgo }),
    );
    await t.repos.schedules.create(
      slot({
        id: "slot-content",
        slot: "content",
        lastOutcome: "needs_owner",
        lastRunAt: new Date(NOW.getTime() - 25 * HOUR),
      }),
    );
    await t.repos.schedules.create(
      slot({ id: "slot-search", slot: "search", lastOutcome: "ran", lastRunAt: hourAgo }),
    );
    for (const id of ["conn-2", "conn-3"]) {
      await seedConnection(t.repos, t.hub.vault, NOW, {
        id,
        botId: "bot",
        userId: "owner",
        destinations: Array.from({ length: 60 }, (_, index) => ({
          target: `account-${index}`,
          kind: "social" as const,
        })),
      });
    }
    const view = await autopilotView(t.deps, owner);
    expect(AutopilotViewSchema.parse(view)).toEqual(view);
    expect(view.blocked).toEqual([
      { slot: "measure", outcome: "needs_plan", at: hourAgo.toISOString() },
      { slot: "social", outcome: "human_check", at: hourAgo.toISOString() },
    ]);
    expect(view.rows[0]?.destinations).toHaveLength(100);
  });

  it("counts a CMS that can't unpublish apart, and never offers it for live articles", async () => {
    const t = await setup();
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-notion",
      botId: "bot",
      userId: "owner",
      provider: "notion",
      destinations: [{ target: "db", kind: "cms", name: "Notes" }],
    });
    const row = (await autopilotView(t.deps, owner)).rows[1];
    expect(row?.destinations.map((each) => each.id)).toEqual([BLOG]);
    expect(row?.otherDestinations).toBe(1);
  });
});

describe("autopilot settings", () => {
  it("change by compare-and-set on the version, 0 before the row exists", async () => {
    const t = await setup();
    const created = await setAutopilot(t.deps, { ...owner, version: 0, quietFrom: 1320 });
    expect(created.settings).toMatchObject({ quietFrom: 1320, quietTo: 480, version: 1 });
    await expect(setAutopilot(t.deps, { ...owner, version: 0, discloseAi: true })).rejects.toThrow(
      MarketingAutopilotConflictError,
    );
    const changed = await setAutopilot(t.deps, { ...owner, version: 1, discloseAi: true });
    expect(changed.settings).toMatchObject({ quietFrom: 1320, discloseAi: true, version: 2 });
    expect(await autopilotSettings(t.deps, "bot")).toMatchObject({ discloseAi: true, version: 2 });
  });

  it("re-spaces queued items when quiet hours change, and hands back one with no time left", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    // 5:00 PM and 6:00 PM in New York, three hours apart by now.
    const first = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T21:00:00.000Z"),
    });
    const late = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-13T00:00:00.000Z"),
      createdAt: new Date(NOW.getTime() - 3 * DAY + 2 * HOUR),
    });
    await t.repos.marketingItems.create(first);
    await t.repos.marketingItems.create(late);
    // Quiet from 4:00 PM: the first moves to 8:00 AM tomorrow; the second would expire first.
    await setAutopilot(t.deps, { ...owner, version: 0, quietFrom: 16 * 60 });
    expect(await t.stored(first.id)).toMatchObject({
      status: "scheduled",
      scheduledFor: at("2026-10-13T12:00:00.000Z"),
    });
    expect(await t.stored(late.id)).toMatchObject({ status: "proposed", needs: "missed" });
    expect(await t.stored(late.id)).not.toHaveProperty("scheduledFor");
    expect(t.queue.jobs.map((job) => job.runAt)).toEqual([at("2026-10-13T12:00:00.000Z")]);
  });

  it("pause the whole bot once, returning what is queued, and resume it", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const queued = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    await t.repos.marketingItems.create(queued);
    const paused = await pauseAutopilot(t.deps, owner);
    expect(paused.settings.pausedAt).toBe(NOW.toISOString());
    expect(await t.stored(queued.id)).toMatchObject({
      status: "proposed",
      needs: "paused",
      grantId: "mandate-x",
    });
    t.clock.now = new Date(NOW.getTime() + MINUTE);
    // A second Pause keeps when it first paused.
    expect((await pauseAutopilot(t.deps, owner)).settings.pausedAt).toBe(NOW.toISOString());
    const resumed = await resumeAutopilot(t.deps, owner);
    expect(resumed.settings).not.toHaveProperty("pausedAt");
    expect((await autopilotSettings(t.deps, "bot")).pausedAt).toBeNull();
    // Resume re-gated it, a hold from now.
    expect(await t.stored(queued.id)).toMatchObject({
      status: "scheduled",
      scheduledFor: new Date(t.clock.now.getTime() + 2 * HOUR),
    });
    expect(await t.stored(queued.id)).not.toHaveProperty("needs");
  });

  it("pauses all recurring work independently and preserves disabled schedules and publishing pause", async () => {
    const t = await setup();
    await t.repos.schedules.create(slot({ id: "slot-content", slot: "content", enabled: false }));
    await t.repos.standingGrants.create(mandate());
    const schedules = await t.repos.schedules.listByBot("bot");
    await pauseAutopilot(t.deps, owner);
    const paused = await pauseAutopilot(t.deps, { ...owner, work: "all" });
    expect(paused.settings).toMatchObject({
      pausedAt: NOW.toISOString(),
      workPausedAt: NOW.toISOString(),
    });
    expect(paused.rows.find((row) => row.scope === "x_posts")?.state).toBe("paused");
    // Independent pauses cannot clear each other, and resume never rewrites schedule choices.
    const resumed = await resumeAutopilot(t.deps, { ...owner, work: "all" });
    expect(resumed.settings.workPausedAt).toBeUndefined();
    expect(resumed.settings.pausedAt).toBe(NOW.toISOString());
    expect(await t.repos.schedules.listByBot("bot")).toEqual(schedules);
    await pauseAutopilot(t.deps, { ...owner, work: "all" });
    const publishing = await resumeAutopilot(t.deps, owner);
    expect(publishing.settings.pausedAt).toBeUndefined();
    expect(publishing.settings.workPausedAt).toBe(NOW.toISOString());
    expect(publishing.rows.find((row) => row.scope === "x_posts")?.state).toBe("paused");
  });
});

describe("autopilot mandates", () => {
  it("allow creates a 30-day mandate under the current consent and re-gates what it held", async () => {
    const t = await setup();
    const held = post({ needs: "first_post" });
    await t.repos.marketingItems.create(held);
    await t.repos.marketingItems.create(ownerPost());
    const view = await allowAutopilot(t.deps, { ...allowX, quietFrom: 22 * 60, quietTo: 7 * 60 });
    const [created] = (await t.repos.standingGrants.listByBot("bot")).filter(
      (g) => g.scope === "x_posts",
    );
    expect(created).toMatchObject({
      scope: "x_posts",
      destinationId: SOCIAL,
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      createdAt: NOW,
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      revokedAt: null,
    });
    expect(view.rows[0]).toMatchObject({ state: "on", queued: 1 });
    expect(view.settings).toMatchObject({ quietFrom: 1320, quietTo: 420, version: 1 });
    expect(await t.stored(held.id)).toMatchObject({
      status: "scheduled",
      grantId: created?.id,
      scheduledFor: new Date(NOW.getTime() + 2 * HOUR),
    });
    // The mandate never reaches grants.list.
    expect(await listStandingGrants(t.deps, owner)).toEqual([]);
  });

  it("allow again revokes the old mandate, re-points its queue there and returns the rest", async () => {
    const t = await setup();
    await seedConnection(t.repos, t.hub.vault, NOW, {
      id: "conn-2",
      botId: "bot",
      userId: "owner",
      destinations: [{ target: "account", kind: "social" }],
    });
    const other = destinationId("conn-2", "account");
    await t.repos.standingGrants.create(mandate());
    const here = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    const there = post({
      status: "scheduled",
      grantId: "mandate-x",
      destinationId: other,
      scheduledFor: at("2026-10-12T21:00:00.000Z"),
    });
    await t.repos.marketingItems.create(here);
    await t.repos.marketingItems.create(there);
    t.clock.now = new Date(NOW.getTime() + MINUTE);
    await allowAutopilot(t.deps, { ...allowX, mandates: [{ ...allowX.mandates[0]!, cap: 3 }] });
    expect((await t.grant("mandate-x")).revokedAt).toEqual(t.clock.now);
    const fresh = (await t.repos.standingGrants.listByBot("bot")).find((g) => g.revokedAt === null);
    expect(fresh).toMatchObject({ cap: 3 });
    expect(await t.stored(here.id)).toMatchObject({
      status: "scheduled",
      grantId: fresh?.id,
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    expect(await t.stored(there.id)).toMatchObject({ status: "proposed", grantId: "mandate-x" });
    expect(await t.stored(there.id)).not.toHaveProperty("needs");
  });

  it("refuses an Allow without a hub, at a disconnected destination, a CMS that can't unpublish, or a skill turned off", async () => {
    const noHub = await setup({ hub: false });
    await expect(allowAutopilot(noHub.deps, allowX)).rejects.toThrow(MandateRefusedError);
    expect(await noHub.repos.standingGrants.listByBot("bot")).toEqual([]);

    const t = await setup();
    await t.repos.connections.update({ ...t.connection, status: "expired" });
    await expect(allowAutopilot(t.deps, allowX)).rejects.toThrow(MandateRefusedError);

    const cms = await setup();
    await seedConnection(cms.repos, cms.hub.vault, NOW, {
      id: "conn-wp",
      botId: "bot",
      userId: "owner",
      provider: "wordpress",
      destinations: [{ target: "site", kind: "cms", name: "Example blog" }],
    });
    const live = (destination: string) => ({
      ...owner,
      consentVersion: 1 as const,
      mandates: [
        { scope: "cms_publish" as const, destinationId: destination, cap: 1, holdMinutes: 240 },
      ],
    });
    // WordPress can unpublish, but this server has no adapter for it.
    await expect(allowAutopilot(cms.deps, live(destinationId("conn-wp", "site")))).rejects.toThrow(
      MandateRefusedError,
    );
    // An X account can't carry articles.
    await expect(allowAutopilot(cms.deps, live(SOCIAL))).rejects.toThrow(MandateRefusedError);
    await expect(allowAutopilot(cms.deps, live(BLOG))).resolves.toMatchObject({
      rows: [
        { scope: "x_posts", state: "off" },
        { scope: "cms_publish", state: "on" },
      ],
    });

    // An adapter that can't unpublish, or a CMS off the list even with an adapter: refused.
    const noUnpublish = await setup();
    const { unpublish: _gone, ...drafty } = noUnpublish.hub.cms;
    const plainCms = { ...noUnpublish.deps.connections } as NonNullable<
      typeof noUnpublish.deps.connections
    >;
    plainCms.providers = createProviderRegistry({
      social: { fake: noUnpublish.hub.social },
      cms: { fake: drafty, shopify: drafty },
    });
    await seedConnection(noUnpublish.repos, noUnpublish.hub.vault, NOW, {
      id: "conn-shop",
      botId: "bot",
      userId: "owner",
      provider: "shopify",
      destinations: [{ target: "store", kind: "cms", name: "Example store" }],
    });
    for (const destination of [BLOG, destinationId("conn-shop", "store")]) {
      await expect(
        allowAutopilot({ ...noUnpublish.deps, connections: plainCms }, live(destination)),
      ).rejects.toThrow(MandateRefusedError);
    }
    const listed = await setup();
    listed.hub.deps.providers.cms.shopify = listed.hub.cms;
    await seedConnection(listed.repos, listed.hub.vault, NOW, {
      id: "conn-shop",
      botId: "bot",
      userId: "owner",
      provider: "shopify",
      destinations: [{ target: "store", kind: "cms", name: "Example store" }],
    });
    await expect(
      allowAutopilot(listed.deps, live(destinationId("conn-shop", "store"))),
    ).rejects.toThrow(MandateRefusedError);
    expect(await listed.repos.standingGrants.listByBot("bot")).toEqual([]);

    const off = await setup();
    await off.repos.skills.update({
      botId: "bot",
      skillId: "x",
      enabled: false,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await expect(allowAutopilot(off.deps, allowX)).rejects.toThrow(MandateRefusedError);
    // A request off the scope's rules never gets that far.
    await expect(
      allowAutopilot(t.deps, { ...allowX, mandates: [{ ...allowX.mandates[0]!, cap: 9 }] }),
    ).rejects.toThrow(MandateRefusedError);
  });

  it("turn off one scope with a targeted revoke, idempotently, returning its queue with no chip", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    await t.repos.standingGrants.create(articles());
    const queued = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    await t.repos.marketingItems.create(queued);
    await turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" });
    expect((await t.grant("mandate-x")).revokedAt).toEqual(NOW);
    expect((await t.grant("mandate-cms")).revokedAt).toBeNull();
    expect(await t.stored(queued.id)).toMatchObject({ status: "proposed" });
    expect(await t.stored(queued.id)).not.toHaveProperty("needs");
    t.clock.now = new Date(NOW.getTime() + MINUTE);
    await turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" });
    expect((await t.grant("mandate-x")).revokedAt).toEqual(NOW);
  });

  it("resume one scope by clearing its breaker's pause, and re-gate what it held", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ pausedAt: NOW, pauseReason: "refused" }));
    await t.repos.marketingItems.create(ownerPost());
    const held = post({ needs: "paused", grantId: "mandate-x" });
    await t.repos.marketingItems.create(held);
    await resumeAutopilot(t.deps, { ...owner, scope: "x_posts" });
    expect(await t.grant("mandate-x")).toEqual(mandate());
    expect(await t.stored(held.id)).toMatchObject({ status: "scheduled" });
  });

  it("refuse an Allow without a connections hub, writing nothing", async () => {
    const t = await setup({ hub: false });
    await expect(allowAutopilot(t.deps, allowX)).rejects.toThrow(MandateRefusedError);
    expect(await t.repos.standingGrants.listByBot("bot")).toEqual([]);
  });
});

describe("autopilot gate, failing closed", () => {
  it("routes a proposal no mandate covers to the owner's tap, exactly as before", async () => {
    const t = await setup();
    const input = {
      bot: { id: "bot", userId: "owner" },
      draft: post(),
      criticPassed: true,
      competitors: [],
    };
    expect(await routeProposal(t.deps, input)).toEqual({ kind: "ask" });
    expect(await covers(t.deps, { botId: "bot", channel: "x", destinationId: SOCIAL })).toEqual({
      covered: false,
      cap: 0,
    });
    expect(await regateReturned(t.deps, "bot")).toBe(0);
  });

  it("sends nothing at its time without a connections hub", async () => {
    const t = await setup({ hub: false });
    await t.repos.standingGrants.create(mandate());
    const scheduled = post({ status: "scheduled", grantId: "mandate-x", scheduledFor: NOW });
    expect(await checkAtSend(t.deps, scheduled, NOW)).toEqual({ kind: "wait" });
  });

  it("names one lock per bot", () => {
    expect(autopilotLockKey("bot")).toBe("autopilot:bot");
  });
});

describe("routing a proposal", () => {
  it("schedules a draft a live mandate covers, a hold out and spaced", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    await t.repos.marketingItems.create(ownerPost());
    const first = await propose(t, post());
    expect(first.route).toMatchObject({
      kind: "auto",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    const second = await propose(t, post());
    expect(second.route).toMatchObject({
      kind: "auto",
      scheduledFor: at("2026-10-12T21:00:00.000Z"),
    });
    expect((await propose(t, post())).route).toEqual({
      kind: "refuse",
      message: "X is full: 2 queued to go out. Propose nothing more on X until they do.",
    });
    // The model's own later time stands.
    await turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" });
    await t.repos.standingGrants.create(mandate({ id: "mandate-2", cap: 5 }));
    const timed = await propose(t, post({ scheduledFor: at("2026-10-13T15:00:00.000Z") }));
    expect(timed.route).toMatchObject({ scheduledFor: at("2026-10-13T15:00:00.000Z") });
  });

  it("holds sensitive, unchecked and first copy, and trips the fee breaker only past a plain post", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ feeCapMillicents: 100_000 }));
    expect((await propose(t, post())).route).toEqual({ kind: "ask", needs: "first_post" });
    await t.repos.marketingItems.create(post({ status: "published", approvedAt: NOW }));
    expect((await propose(t, post({ body: "Our prices start at $5." }))).route).toEqual({
      kind: "ask",
      needs: "sensitive",
    });
    expect(
      (
        await propose(t, post({ body: "Better than Example Rival." }), {
          competitors: ["Example Rival"],
        })
      ).route,
    ).toEqual({
      kind: "ask",
      needs: "sensitive",
    });
    expect((await propose(t, post(), { criticPassed: false })).route).toEqual({
      kind: "ask",
      needs: "check",
    });
    // Spent 98,000 of 100,000: a link post can't fit, a plain one still could.
    await t.repos.marketingItems.create(
      post({
        status: "published",
        grantId: "mandate-x",
        chargedMillicents: 98_000,
        publishedAt: NOW,
      }),
    );
    expect(
      (await propose(t, post({ body: "Read it at https://example.com/tides today." }))).route,
    ).toEqual({
      kind: "ask",
      needs: "budget",
    });
    expect((await t.grant("mandate-x")).pausedAt).toBeUndefined();
    await t.repos.marketingItems.create(
      post({
        status: "published",
        grantId: "mandate-x",
        chargedMillicents: 1_000,
        publishedAt: NOW,
      }),
    );
    expect((await propose(t, post())).route).toEqual({
      kind: "ask",
      needs: "budget",
      trip: "spend",
    });
    expect(await t.grant("mandate-x")).toMatchObject({ pausedAt: NOW, pauseReason: "spend" });
  });

  it("asks plainly at another destination, a disconnected one, or for a channel autopilot never takes", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    await t.repos.marketingItems.create(post({ status: "published", approvedAt: NOW }));
    expect((await propose(t, post({ destinationId: "conn-9:account" }))).route).toEqual({
      kind: "ask",
    });
    expect((await propose(t, post({ channel: "linkedin" }))).route).toEqual({ kind: "ask" });
    expect((await propose(t, post({ kind: "reply" }))).route).toEqual({ kind: "ask" });
    expect((await propose(t, post({ path: "handoff", destinationId: undefined }))).route).toEqual({
      kind: "ask",
    });
    await t.repos.connections.update({ ...t.connection, status: "expired" });
    expect((await propose(t, post())).route).toEqual({ kind: "ask" });
  });

  it("creates the scheduled row under the lock, so a pause can't slip in after the slot is picked", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    await t.repos.marketingItems.create(ownerPost());
    const draft = post();
    let paused: Promise<unknown> = Promise.resolve();
    let pauseDone = false;
    const routed = routeProposal(t.deps, {
      bot: { id: "bot", userId: "owner" },
      draft,
      criticPassed: true,
      competitors: [],
      onAuto: async (route) => {
        // The owner pauses while the row is being made; give the pause every chance to run.
        paused = pauseAutopilot(t.deps, owner).then(() => {
          pauseDone = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        // It waits for the lock instead.
        expect(pauseDone).toBe(false);
        await t.repos.marketingItems.create({
          ...draft,
          status: "scheduled",
          grantId: route.grant.id,
          scheduledFor: route.scheduledFor,
        });
      },
    });
    expect((await routed).kind).toBe("auto");
    await paused;
    // The pause ran after the row existed, so it handed it back rather than missing it.
    expect(await t.stored(draft.id)).toMatchObject({ status: "proposed", needs: "paused" });
  });

  it("covers a destination only under a live, unpaused mandate there", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ cap: 5 }));
    const x = { botId: "bot", channel: "x" as const, destinationId: SOCIAL };
    expect(await covers(t.deps, x)).toEqual({ covered: true, cap: 5 });
    expect(await covers(t.deps, { ...x, destinationId: undefined })).toEqual({
      covered: false,
      cap: 0,
    });
    expect(await covers(t.deps, { ...x, channel: "linkedin" })).toEqual({ covered: false, cap: 0 });
    await pauseAutopilot(t.deps, owner);
    expect(await covers(t.deps, x)).toEqual({ covered: false, cap: 0 });
    await resumeAutopilot(t.deps, owner);
    await t.repos.connections.update({ ...t.connection, status: "expired" });
    expect(await covers(t.deps, x)).toEqual({ covered: false, cap: 0 });
    await t.repos.connections.update({ ...t.connection, version: 2, status: "connected" });
    expect(await covers(t.deps, x)).toEqual({ covered: true, cap: 5 });
    await tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "refused" });
    expect(await covers(t.deps, x)).toEqual({ covered: false, cap: 0 });
  });
});

describe("re-gating held items", () => {
  it("carries first posts on only once the owner published, and budget only once fees fit", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ feeCapMillicents: 100_000 }));
    const first = post({ needs: "first_post", createdAt: new Date(NOW.getTime() - HOUR) });
    // A link post costs 20,000: over the limit while 98,000 is spent.
    const budget = post({ needs: "budget", body: "Read it at https://example.com/tides now." });
    const kept = ["sensitive", "check", "stopped", "missed"].map((needs) =>
      post({ needs: needs as MarketingItem["needs"] }),
    );
    for (const item of [first, budget, ...kept]) await t.repos.marketingItems.create(item);
    // 98,000 spent: room for one more post's fees, not two.
    const spent = post({
      status: "published",
      grantId: "mandate-x",
      chargedMillicents: 98_000,
      publishedAt: NOW,
    });
    await t.repos.marketingItems.create(spent);
    expect(await regateReturned(t.deps, "bot")).toBe(0);
    await t.repos.marketingItems.create(ownerPost());
    expect(await regateReturned(t.deps, "bot")).toBe(1);
    expect(await t.stored(first.id)).toMatchObject({ status: "scheduled", grantId: "mandate-x" });
    expect(await t.stored(budget.id)).toMatchObject({ status: "proposed", needs: "budget" });
    // A month on, the fees rolled off.
    t.clock.now = new Date(NOW.getTime() + 31 * DAY);
    await t.repos.standingGrants.create(
      mandate({
        id: "renewed",
        createdAt: t.clock.now,
        expiresAt: new Date(t.clock.now.getTime() + 30 * DAY),
      }),
    );
    const fresh = post({ needs: "budget", createdAt: t.clock.now });
    await t.repos.marketingItems.create(fresh);
    expect(await regateReturned(t.deps, "bot")).toBe(1);
    expect(await t.stored(fresh.id)).toMatchObject({ status: "scheduled", grantId: "renewed" });
    for (const item of kept) expect((await t.stored(item.id)).status).toBe("proposed");
  });

  it("never re-gates while the bot or the mandate is paused, or past the queue", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate({ cap: 1 }));
    await t.repos.marketingItems.create(post({ status: "published", approvedAt: NOW }));
    const a = post({ needs: "paused", createdAt: new Date(NOW.getTime() - 2 * MINUTE) });
    const b = post({ needs: "paused", createdAt: new Date(NOW.getTime() - MINUTE) });
    await t.repos.marketingItems.create(a);
    await t.repos.marketingItems.create(b);
    await pauseAutopilot(t.deps, owner);
    expect(await regateReturned(t.deps, "bot")).toBe(0);
    await resumeAutopilot(t.deps, owner);
    // Oldest first, and one queued fills a cap of one.
    expect((await t.stored(a.id)).status).toBe("scheduled");
    expect((await t.stored(b.id)).status).toBe("proposed");
  });
});

describe("breakers", () => {
  it("a pause, then a stale pause, leaves a revoked mandate revoked", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    expect(await t.repos.standingGrants.pause("bot", "mandate-x", NOW, "refused")).toBe(true);
    expect(await t.repos.standingGrants.revoke("bot", "mandate-x", NOW)).toBe(true);
    expect(await t.repos.standingGrants.pause("bot", "mandate-x", NOW, "failures")).toBe(false);
    expect(await t.grant("mandate-x")).toMatchObject({ revokedAt: NOW, pauseReason: "refused" });
  });

  it("turn off during a breaker trip leaves the mandate revoked", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    await Promise.all([
      tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "removed" }),
      turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" }),
      tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "refused" }),
    ]);
    expect((await t.grant("mandate-x")).revokedAt).toEqual(NOW);
    expect(await covers(t.deps, { botId: "bot", channel: "x", destinationId: SOCIAL })).toEqual({
      covered: false,
      cap: 0,
    });
  });

  it("writes a mandate, the queue and the settings only under autopilot:{bot}", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const queued = post({ status: "scheduled", grantId: "mandate-x", scheduledFor: NOW });
    await t.repos.marketingItems.create(queued);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = t.deps.locks.withLock(autopilotLockKey("bot"), () => gate);
    const writes = [
      tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "refused" }),
      turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" }),
      pauseAutopilot(t.deps, owner),
      returnQueued(t.deps, "bot", { needs: "paused" }),
      endMandate(t.deps, "bot", "mandate-x"),
    ];
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Nothing is written while another holder has the lock.
    expect(await t.grant("mandate-x")).toEqual(mandate());
    expect(await t.stored(queued.id)).toEqual(queued);
    expect(await t.repos.marketingAutopilot.find("bot")).toBeNull();
    release();
    await holding;
    await Promise.all(writes);
    expect(await t.grant("mandate-x")).toMatchObject({ revokedAt: NOW, pauseReason: "refused" });
    expect(await t.stored(queued.id)).toMatchObject({ status: "proposed", needs: "paused" });
  });

  it("a trip pauses once, keeping the first reason, and returns the queue held paused", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const queued = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    await t.repos.marketingItems.create(queued);
    expect(await tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "refused" })).toBe(
      true,
    );
    expect(await tripMandate(t.deps, { botId: "bot", scope: "x_posts", reason: "failures" })).toBe(
      false,
    );
    expect(await t.grant("mandate-x")).toMatchObject({ pausedAt: NOW, pauseReason: "refused" });
    expect(await t.stored(queued.id)).toMatchObject({ status: "proposed", needs: "paused" });
    expect(await returnQueued(t.deps, "bot")).toBe(0);
  });

  it("three Stops end the mandate, counting only stops since it began", async () => {
    const t = await setup();
    const renewed = new Date(NOW.getTime() - DAY);
    await t.repos.standingGrants.create(mandate({ createdAt: renewed }));
    const stopped = (minutesAgo: number) =>
      post({
        stoppedAt: new Date(NOW.getTime() - minutesAgo * MINUTE),
        createdAt: new Date(NOW.getTime() - 2 * DAY),
      });
    // One before the renewal, two since: not yet.
    await t.repos.marketingItems.create(stopped(2 * 24 * 60 - 10));
    await t.repos.marketingItems.create(stopped(30));
    await t.repos.marketingItems.create(stopped(20));
    expect(await tripOnStop(t.deps, "bot", "x_posts")).toBe(false);
    const queued = post({
      status: "scheduled",
      grantId: "mandate-x",
      scheduledFor: at("2026-10-12T18:00:00.000Z"),
    });
    await t.repos.marketingItems.create(queued);
    await t.repos.marketingItems.create(stopped(10));
    expect(await tripOnStop(t.deps, "bot", "x_posts")).toBe(true);
    expect(await t.grant("mandate-x")).toMatchObject({ revokedAt: NOW, pauseReason: "stops" });
    expect(await t.stored(queued.id)).toMatchObject({ status: "proposed" });
    expect(await t.stored(queued.id)).not.toHaveProperty("needs");
  });

  it("a failure maps to its breaker; a broken attempt never trips refused; two failures in a row do", async () => {
    const cases: [Parameters<typeof tripOnFailure>[2], boolean, string | null][] = [
      ["auth", false, "reconnect"],
      ["rate_limit", true, "rate_limit"],
      ["provider", true, "refused"],
      ["provider", false, null],
      ["network", true, null],
    ];
    for (const [failure, providerCall, reason] of cases) {
      const t = await setup();
      await t.repos.standingGrants.create(mandate());
      const failed = post({ status: "failed", grantId: "mandate-x", failure });
      await t.repos.marketingItems.create(failed);
      expect(await tripOnFailure(t.deps, failed, failure, { providerCall }), `${failure}`).toBe(
        reason,
      );
      expect((await t.grant("mandate-x")).pauseReason ?? null).toBe(reason);
    }
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const ended = (
      status: MarketingItem["status"],
      minutes: number,
      over: Partial<MarketingItem> = {},
    ) =>
      post({
        status,
        grantId: "mandate-x",
        updatedAt: new Date(NOW.getTime() + minutes * MINUTE),
        publishedAt: new Date(NOW.getTime() + minutes * MINUTE),
        ...over,
      });
    // A stuck send, then a broken thread (a receipt), then one more failure: not two in a row.
    await t.repos.marketingItems.create(ended("failed", 1, { failure: "network" }));
    await t.repos.marketingItems.create(ended("published", 2, { failure: "provider" }));
    const third = ended("failed", 3, { failure: "network" });
    await t.repos.marketingItems.create(third);
    expect(await tripOnFailure(t.deps, third, "network", { providerCall: true })).toBeNull();
    const fourth = ended("failed", 4, { failure: "provider" });
    await t.repos.marketingItems.create(fourth);
    expect(await tripOnFailure(t.deps, fourth, "provider", { providerCall: false })).toBe(
      "failures",
    );
    // The owner's own approvals never trip.
    const u = await setup();
    await u.repos.standingGrants.create(mandate());
    const mine = post({ status: "failed", grantId: "mandate-x", approvedAt: NOW, failure: "auth" });
    expect(await tripOnFailure(u.deps, mine, "auth", { providerCall: true })).toBeNull();
  });

  it("a removal trips, but never the owner's own take down", async () => {
    const t = await setup();
    await t.repos.standingGrants.create(mandate());
    const takenDown = post({ status: "removed", grantId: "mandate-x", takenDownAt: NOW });
    expect(await tripOnRemoved(t.deps, takenDown)).toBe(false);
    expect(
      await tripOnRemoved(t.deps, {
        ...takenDown,
        destinationId: "conn-9:account",
        takenDownAt: undefined,
      }),
    ).toBe(false);
    const { takenDownAt: _none, ...removed } = takenDown;
    expect(await tripOnRemoved(t.deps, removed)).toBe(true);
    expect(await t.grant("mandate-x")).toMatchObject({ pauseReason: "removed" });
  });
});

describe("autopilot end to end", () => {
  it("allow, hold the first post, re-gate, stop, edit, send, take down, trip, resume, turn off", async () => {
    const t = await setup();
    const deliver = (id: string) => publishDeliverJob(t.jobDeps, { botId: "bot", itemId: id });
    // The fake posts at the clock's time, under digit ids.
    let posted = 0;
    t.hub.social.publish = async (input) => {
      t.hub.social.calls.push(input);
      posted += 1;
      return { remoteId: `17000000000000000${posted}`, at: t.clock.now };
    };
    const chatDeps = {
      repos: t.repos,
      now: t.deps.now,
      locks: t.deps.locks,
      events: t.events,
      jobs: t.queue,
    };

    // 1. The owner allows X: 2 a day, a 2 h wait, $5 of fees.
    await allowAutopilot(t.deps, allowX);
    const grantId = (await t.repos.standingGrants.listByBot("bot"))[0]?.id as string;

    // 2. A Social run proposes two posts; both wait for the first post's tap.
    const a = await propose(t, post({ id: "a" }));
    const b = await propose(t, post({ id: "b", createdAt: new Date(NOW.getTime() + 1) }));
    expect([a.route, b.route]).toEqual([
      { kind: "ask", needs: "first_post" },
      { kind: "ask", needs: "first_post" },
    ]);
    await approveMarketingItem(chatDeps, { ...owner, id: "a", version: 1 });
    await deliver("a");
    expect(await t.stored("a")).toMatchObject({ status: "published", approvedAt: NOW });

    // 3. The next Social run re-gates the other at its start, then proposes more.
    t.clock.now = new Date(NOW.getTime() + 10 * MINUTE);
    expect(await regateReturned(t.deps, "bot")).toBe(1);
    const c = await propose(t, post({ id: "c", createdAt: t.clock.now }));
    const d = await propose(t, post({ id: "d", createdAt: t.clock.now }));
    expect(d.route).toMatchObject({ kind: "refuse" });
    const queued = [await t.stored("b"), await t.stored("c")];
    const times = queued.map((item) => item.scheduledFor?.getTime() ?? 0);
    expect(queued.map((item) => item.status)).toEqual(["scheduled", "scheduled"]);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(t.clock.now.getTime() + 2 * HOUR);
    expect(Math.abs((times[1] ?? 0) - (times[0] ?? 0))).toBeGreaterThanOrEqual(3 * HOUR);
    for (const time of times) {
      const hour = Number(
        new Intl.DateTimeFormat("en-US", {
          timeZone: NY,
          hour: "2-digit",
          hourCycle: "h23",
        }).format(time),
      );
      expect(hour >= 8 && hour < 21, `${new Date(time).toISOString()}`).toBe(true);
    }
    expect(c.route).toMatchObject({ kind: "auto" });

    // 4. The owner stops one: it waits in Needs you.
    const stoppedC = await stopMarketingItem(t.deps, {
      ...owner,
      id: "c",
      version: (await t.stored("c")).version,
    });
    expect(stoppedC).toMatchObject({
      status: "proposed",
      needs: "stopped",
      stoppedAt: t.clock.now,
    });
    expect(wireMarketingItem(stoppedC).needs).toBe("stopped");

    // 5. Another goes in, and the owner edits it: still in Going out at its time.
    const e = await propose(t, post({ id: "e", createdAt: t.clock.now }));
    expect(e.route).toMatchObject({ kind: "auto" });
    const eTime = (await t.stored("e")).scheduledFor;
    const edited = await editMarketingItem(chatDeps, {
      ...owner,
      id: "e",
      version: 1,
      body: "Tide tables for every harbour, at a glance.",
    });
    expect(edited).toMatchObject({ status: "scheduled", scheduledFor: eTime, grantId });

    // 6. At its time, b goes out under autopilot.
    t.clock.now = (await t.stored("b")).scheduledFor as Date;
    await deliver("b");
    const sentB = await t.stored("b");
    expect(sentB).toMatchObject({ status: "published", grantId, chargedMillicents: 1_500 });
    expect(sentB.approvedAt).toBeUndefined();
    expect(MarketingItemSchema.safeParse(wireMarketingItem(sentB)).success).toBe(true);

    // 7. The owner takes it down: deleted at X, no breaker.
    const down = await takeDownMarketingItem(t.deps, { ...owner, id: "b", version: sentB.version });
    expect(down).toMatchObject({ status: "removed", takenDownAt: t.clock.now });
    expect(t.hub.social.removed).toEqual([sentB.remoteId]);
    expect((await t.grant(grantId)).pausedAt).toBeUndefined();

    // 8. e goes out; a later post queues; X then reports e removed: X pauses.
    t.clock.now = eTime as Date;
    await deliver("e");
    expect((await t.stored("e")).status).toBe("published");
    const f = await propose(t, post({ id: "f", createdAt: t.clock.now }));
    expect(f.route).toMatchObject({ kind: "auto" });
    t.clock.now = new Date((eTime as Date).getTime() + DAY);
    t.hub.social.metricsAnswer = null;
    t.hub.social.verifyAnswer = "removed";
    await measureItemJob(t.jobDeps, { botId: "bot", itemId: "e" });
    expect(await t.stored("e")).toMatchObject({ status: "removed" });
    expect(await t.grant(grantId)).toMatchObject({ pauseReason: "removed" });
    expect(await t.stored("f")).toMatchObject({ status: "proposed", needs: "paused" });

    // 9. Resume re-gates it.
    await resumeAutopilot(t.deps, { ...owner, scope: "x_posts" });
    expect(await t.stored("f")).toMatchObject({ status: "scheduled", grantId });

    // 10. Turn off: the queue goes back with no chip.
    await turnOffAutopilot(t.deps, { ...owner, scope: "x_posts" });
    const returned = await t.stored("f");
    expect(returned.status).toBe("proposed");
    expect(returned.needs).toBeUndefined();

    // 11. grants.list never lists the mandate.
    expect(await listStandingGrants(t.deps, owner)).toEqual([]);
    expect(t.hub.social.calls).toHaveLength(3);
  });
});
