import type { CmoRole, ReviewChannel, TriedExperiment, WeeklyPlan } from "@hush/contracts";
import {
  CMO_PAGE_TITLES,
  CMO_PRIOR_KIT_BODIES,
  CMO_REVIEW_HEADINGS,
  CMO_ROLES,
  destinationId,
  findBotTemplate,
  WeeklyPlanSchema,
  WeeklyReviewSchema,
} from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { reviewDigest } from "./cmo-digest.js";
import { cmoTimeZone } from "./cmo-slots.js";
import { ensureCmoStructure, findCmoPage } from "./cmo-space.js";
import { templatePageId } from "./cmo-structure.js";
import type { Bot, MarketingItem, Page } from "./domain.js";
import type { RateSide, ReviewDecision } from "./growth.js";
import {
  daysLeftInWeek,
  experimentVerdict,
  isReviewDue,
  planCeiling,
  planInForce,
  planQuota,
  rangeLabel,
  recordReview,
  renderDoneEntry,
  renderExperiments,
  renderReviewEntry,
  renderRunning,
  renderThisWeek,
  reviewFacts,
  reviewWindow,
  setSection,
  triedExperiment,
  weekNumbers,
  withEntry,
} from "./growth.js";
import { PROPOSE_DAILY_LIMITS, proposeItem } from "./item-tools.js";
import { createRecordingQueue, seedConnection } from "./jobs/test-support.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash } from "./marketing-items.js";
import { marketingResults } from "./marketing-results.js";
import { createMemoryRepos } from "./memory.js";
import { createMemoryVault } from "./secret-vault.js";
import { createBot } from "./services.js";
import { seedEntitlement } from "./test-support.js";

// Fake ids and sample content only. Monday 12 October 2026, 07:00 UTC.
const MONDAY = new Date("2026-10-12T07:00:00.000Z");
const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);

let made = 0;
function item(over: Partial<MarketingItem> = {}): MarketingItem {
  made += 1;
  const body = `Fictional copy for Example Co, number ${made}.`;
  return {
    id: `item-${made}`,
    botId: "bot",
    kind: "post",
    channel: "x",
    status: "published",
    path: "api",
    title: "Fictional title",
    body,
    bodyHash: marketingBodyHash(body),
    proposedHash: marketingBodyHash(body),
    checks: [],
    metrics: [],
    version: 1,
    createdAt: at("2026-10-05T06:00:00.000Z"),
    updatedAt: at("2026-10-05T06:00:00.000Z"),
    ...over,
  };
}

/** An autopilot X post that went out at `published`, its X samples as given (oldest first). */
function mandatePost(
  published: string,
  samples: { impressions?: number; engagements?: number; at?: string }[] = [],
  over: Partial<MarketingItem> = {},
): MarketingItem {
  return item({
    grantId: "mandate-x",
    publishedAt: at(published),
    metrics: samples.map((sample, index) => ({
      at: at(sample.at ?? `2026-10-1${index}T08:00:00.000Z`),
      source: "x",
      values: {
        ...(sample.impressions !== undefined ? { impressions: sample.impressions } : {}),
        ...(sample.engagements !== undefined ? { engagements: sample.engagements } : {}),
      },
    })),
    ...over,
  });
}

const side = (posts: number, impressions: number, engagements: number): RateSide => ({
  posts,
  impressions,
  engagements,
});

const DECISION: ReviewDecision = {
  learned: "Questions draw replies.",
  experiment: { change: "Open each post with a question" },
  cadence: { x: 14, linkedin: 3 },
  topics: ["setup in 5 minutes", "pricing clarity"],
};

/** A ready CMO on a structured Space, every channel skill on, as a new owner has it. */
async function newCmo(clock: { now: Date }, timeZone = "UTC") {
  const repos = createMemoryRepos();
  await seedEntitlement(repos, "owner");
  const locks = createBotLocks();
  const deps = { repos, now: () => clock.now, locks, jobs: createRecordingQueue() };
  const bot = await createBot(deps, {
    userId: "owner",
    name: "CMO",
    templateId: "cmo",
    clientNonce: "example-cmo",
  });
  const page = async (role: CmoRole) => (await findCmoPage(deps, bot.id, role)) as Page;
  /** Writes the page's body as the bot would, past any revision. */
  const write = async (role: CmoRole, body: string) => {
    const current = await page(role);
    expect(
      await repos.pages.update(
        { ...current, body, revision: current.revision + 1, updatedBy: "bot" },
        current.revision,
      ),
    ).toBe(true);
  };
  const facts = () => reviewFacts(deps, { botId: bot.id, timeZone, daily: PROPOSE_DAILY_LIMITS });
  const record = async (decision: ReviewDecision = DECISION) =>
    recordReview(deps, { botId: bot.id, facts: await facts(), decision });
  return { repos, deps, bot, page, write, facts, record };
}

describe("weeks", () => {
  it("reviews last Monday to Sunday in the CMO's zone, due until this week's plan is stored", () => {
    expect(reviewWindow(MONDAY, "UTC")).toEqual({
      today: "2026-10-12",
      thisMonday: "2026-10-12",
      thisSunday: "2026-10-18",
      lastMonday: "2026-10-05",
      lastSunday: "2026-10-11",
    });
    // Monday 02:00 UTC is still Sunday in New York: the week before.
    expect(reviewWindow(at("2026-10-12T02:00:00.000Z"), "America/New_York")).toMatchObject({
      today: "2026-10-11",
      thisMonday: "2026-10-05",
      lastMonday: "2026-09-28",
    });
    const window = reviewWindow(at("2026-10-14T07:00:00.000Z"), "UTC");
    expect(isReviewDue(undefined, window)).toBe(true);
    expect(isReviewDue({ weekOf: "2026-10-05" }, window)).toBe(true);
    // A missed Monday catches up on Wednesday; once recorded, not again that week.
    expect(isReviewDue({ weekOf: "2026-10-12" }, window)).toBe(false);
    // This week's plan drives the work, and last week's until this week's records; an older one never.
    expect(planInForce({ weekOf: "2026-10-12" }, window)).toEqual({ weekOf: "2026-10-12" });
    expect(planInForce({ weekOf: "2026-10-05" }, window)).toEqual({ weekOf: "2026-10-05" });
    expect(planInForce({ weekOf: "2026-09-28" }, window)).toBeUndefined();
    expect(planInForce(undefined, window)).toBeUndefined();
  });

  it("counts a channel's slot days left this week, today included", () => {
    expect(daysLeftInWeek(["mon", "tue", "wed", "thu", "fri", "sat", "sun"], "2026-10-12")).toBe(7);
    expect(daysLeftInWeek(["tue", "thu", "sat"], "2026-10-15")).toBe(2);
    expect(daysLeftInWeek(["tue", "thu", "sat"], "2026-10-18")).toBe(0);
    expect(rangeLabel("2026-10-12", "2026-10-18")).toBe("12–18 Oct");
    expect(rangeLabel("2026-09-28", "2026-10-04")).toBe("28 Sep–4 Oct");
  });
});

describe("weekNumbers", () => {
  it("counts what went out last week, each item's latest sample once, and only numbers that exist", () => {
    const items = [
      // The latest X sample wins; its Google sample's visits count once.
      mandatePost(
        "2026-10-05T09:00:00.000Z",
        [
          { impressions: 100, engagements: 1 },
          { impressions: 1000, engagements: 30 },
        ],
        {
          metrics: [
            {
              at: at("2026-10-06T08:00:00.000Z"),
              source: "x",
              values: { impressions: 100, engagements: 1 },
            },
            {
              at: at("2026-10-09T08:00:00.000Z"),
              source: "x",
              values: { impressions: 1000, engagements: 30 },
            },
            {
              at: at("2026-10-09T08:00:00.000Z"),
              source: "google",
              values: { days: 7, clicks: 12, impressions: 300, sessions: 31 },
            },
          ],
        },
      ),
      // Sunday night, not read yet: out, but outside the rate.
      mandatePost("2026-10-11T23:30:00.000Z"),
      // Removed since: out and removed.
      mandatePost("2026-10-07T09:00:00.000Z", [{ impressions: 500, engagements: 10 }], {
        status: "removed",
      }),
      // The owner's own post: out, but X's numbers count only on autopilot's (R20).
      item({
        publishedAt: at("2026-10-08T09:00:00.000Z"),
        approvedAt: at("2026-10-08T08:00:00.000Z"),
        metrics: [
          { at: at("2026-10-09T08:00:00.000Z"), source: "x", values: { impressions: 9999 } },
        ],
      }),
      // This week, and the week before: neither counts.
      mandatePost("2026-10-12T05:00:00.000Z", [{ impressions: 50, engagements: 50 }]),
      mandatePost("2026-10-04T22:00:00.000Z", [{ impressions: 50, engagements: 50 }]),
      // An article with two cumulative Google reads: the latest, never their sum.
      item({
        kind: "article",
        channel: "cms",
        publishedAt: at("2026-10-06T10:00:00.000Z"),
        metrics: [
          {
            at: at("2026-10-07T08:00:00.000Z"),
            source: "google",
            values: { days: 7, sessions: 40 },
          },
          {
            at: at("2026-10-11T08:00:00.000Z"),
            source: "google",
            values: { days: 7, sessions: 85 },
          },
        ],
      }),
      item({ channel: "linkedin", publishedAt: at("2026-10-06T10:00:00.000Z") }),
      item({ channel: "linkedin", publishedAt: at("2026-10-09T10:00:00.000Z") }),
      // Proposed, never out.
      item({ status: "proposed", createdAt: at("2026-10-07T08:00:00.000Z") }),
    ];
    const numbers = weekNumbers(items, {
      from: "2026-10-05",
      to: "2026-10-11",
      timeZone: "UTC",
      channels: ["x", "linkedin", "cms"],
    });
    expect(numbers).toEqual([
      {
        channel: "x",
        out: 4,
        removed: 1,
        measured: 2,
        impressions: 1500,
        engagedRate: 40 / 1500,
        visits: 31,
      },
      { channel: "linkedin", out: 2, removed: 0 },
      { channel: "cms", out: 1, removed: 0, visits: 85 },
    ]);
    // A channel in the plan with nothing out reads 0 out; one outside it with nothing is left out.
    expect(
      weekNumbers([], {
        from: "2026-10-05",
        to: "2026-10-11",
        timeZone: "UTC",
        channels: ["reddit"],
      }),
    ).toEqual([{ channel: "reddit", out: 0, removed: 0 }]);
    for (const entry of numbers)
      expect(WeeklyReviewSchema.shape.channels.element.parse(entry)).toEqual(entry);
  });
});

describe("experimentVerdict", () => {
  const baseline = side(4, 100_000, 2000);
  it("calls a change of 15% or more better or worse, and less no clear change", () => {
    expect(experimentVerdict(side(4, 100_000, 2298), baseline).verdict).toBe("no_change");
    expect(experimentVerdict(side(4, 100_000, 2300), baseline)).toEqual({
      verdict: "better",
      rate: 0.023,
      baseline: 0.02,
    });
    expect(experimentVerdict(side(4, 100_000, 1700), baseline).verdict).toBe("worse");
    expect(experimentVerdict(side(4, 100_000, 1702), baseline).verdict).toBe("no_change");
  });

  it("says too few posts under 4 a side or without views", () => {
    expect(experimentVerdict(side(3, 100_000, 9000), baseline)).toEqual({
      verdict: "too_few",
      rate: 0.09,
      baseline: 0.02,
    });
    expect(experimentVerdict(side(4, 100_000, 9000), side(3, 100_000, 2000)).verdict).toBe(
      "too_few",
    );
    expect(experimentVerdict(side(5, 0, 0), baseline)).toEqual({
      verdict: "too_few",
      baseline: 0.02,
    });
  });

  it("judges the stored experiment over its days against the 14 before it", () => {
    const posts = [
      // Baseline: 28 Sep to 11 Oct... the 14 days before 12 Oct, at 2%.
      ...[1, 3, 5, 7].map((day) =>
        mandatePost(`2026-10-0${day}T09:00:00.000Z`, [{ impressions: 1000, engagements: 20 }]),
      ),
      // The experiment's week, 12 to 18 Oct, at 3%.
      ...[12, 13, 14, 15].map((day) =>
        mandatePost(`2026-10-${day}T09:00:00.000Z`, [{ impressions: 1000, engagements: 30 }]),
      ),
    ];
    const tried = triedExperiment(
      posts,
      { channel: "x", change: "Ask a question", startsOn: "2026-10-12", endsOn: "2026-10-18" },
      { lastSunday: "2026-10-18" },
      "UTC",
    );
    expect(tried).toEqual({
      channel: "x",
      change: "Ask a question",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
      verdict: "better",
      rate: 0.03,
      baseline: 0.02,
      posts: 4,
    });
    // Not started by last Sunday: nothing to judge yet.
    expect(
      triedExperiment(
        posts,
        { channel: "x", change: "Ask", startsOn: "2026-10-19", endsOn: "2026-10-25" },
        { lastSunday: "2026-10-18" },
        "UTC",
      ),
    ).toBeUndefined();
  });
});

describe("plan limits", () => {
  it("spreads what the week still needs over the days left, within the day's limit", () => {
    // Spread: 14 over 7 days.
    expect(planQuota({ target: 14, done: 0, daysLeft: 7, dailyMax: 3 })).toBe(2);
    expect(planQuota({ target: 14, done: 10, daysLeft: 4, dailyMax: 3 })).toBe(1);
    // Catch-up, clamped to the day's limit.
    expect(planQuota({ target: 14, done: 4, daysLeft: 2, dailyMax: 3 })).toBe(3);
    // Met already: nothing more, never below 0.
    expect(planQuota({ target: 3, done: 5, daysLeft: 3, dailyMax: 3 })).toBe(0);
    // No slot day left: what is left goes today, within the limit.
    expect(planQuota({ target: 6, done: 4, daysLeft: 0, dailyMax: 3 })).toBe(2);
    expect(planQuota({ target: 6, done: 0, daysLeft: 0, dailyMax: 3 })).toBe(3);
  });

  it("holds a week to the owner's limits: the mandate's cap on X and articles, else the channel's own", () => {
    expect(planCeiling("x", { perDay: PROPOSE_DAILY_LIMITS.x, contentDays: 3 })).toBe(21);
    expect(planCeiling("x", { perDay: 2, contentDays: 3 })).toBe(14);
    expect(planCeiling("linkedin", { perDay: PROPOSE_DAILY_LIMITS.linkedin, contentDays: 3 })).toBe(
      7,
    );
    expect(planCeiling("reddit", { perDay: PROPOSE_DAILY_LIMITS.reddit, contentDays: 3 })).toBe(14);
    expect(planCeiling("cms", { perDay: PROPOSE_DAILY_LIMITS.cms, contentDays: 3 })).toBe(3);
    expect(planCeiling("cms", { perDay: 2, contentDays: 3 })).toBe(6);
  });

  it("reads the ceilings from the owner's mandates and the Content slot's days", async () => {
    const t = await newCmo({ now: MONDAY });
    expect((await t.facts()).ceilings).toEqual({ x: 21, linkedin: 7, reddit: 14, cms: 3 });
    await t.repos.standingGrants.create({
      id: "mandate-x",
      botId: t.bot.id,
      scope: "x_posts",
      destinationId: destinationId("conn-1", "account"),
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      expiresAt: new Date(MONDAY.getTime() + 30 * DAY),
      createdAt: MONDAY,
      revokedAt: null,
    });
    await t.repos.schedules.create({
      id: "content",
      botId: t.bot.id,
      instruction: "Slot content.",
      days: ["mon", "wed", "fri", "sun"],
      time: "09:00",
      timeZone: "UTC",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: true,
      freshStart: true,
      effort: "high",
      slot: "content",
      createdAt: MONDAY,
      updatedAt: MONDAY,
    });
    const facts = await t.facts();
    expect(facts.ceilings).toEqual({ x: 14, linkedin: 7, reddit: 14, cms: 4 });
    expect(facts.autopilot).toEqual({ x: 2 });
  });
});

describe("renderings", () => {
  const tried: TriedExperiment = {
    channel: "x",
    change: "Open each post with a question",
    startsOn: "2026-09-28",
    endsOn: "2026-10-11",
    verdict: "better",
    rate: 0.036,
    baseline: 0.026,
    posts: 12,
  };
  const channels: ReviewChannel[] = [
    {
      channel: "x",
      out: 12,
      removed: 0,
      measured: 9,
      impressions: 4210,
      engagedRate: 0.029,
      visits: 31,
    },
    { channel: "linkedin", out: 3, removed: 0 },
    { channel: "reddit", out: 2, removed: 0 },
    { channel: "cms", out: 1, removed: 0, visits: 85 },
  ];
  const plan: WeeklyPlan = {
    weekOf: "2026-10-12",
    cadence: { x: 14, linkedin: 3, cms: 2 },
    topics: ["setup in 5 minutes", "pricing clarity"],
    experiment: {
      channel: "x",
      change: "Post at 8:30 AM instead of noon",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
      baseline: 0.026,
    },
  };

  it("writes the week's Results entry, the experiments and This week as the owner reads them", () => {
    expect(
      renderReviewEntry({
        weekOf: "2026-10-05",
        channels,
        tried,
        learned: "Questions draw replies; links in the first post don't.",
      }),
    ).toEqual([
      "### Week of 5 Oct",
      "- X: 12 out · 4,210 views · 2.9% engaged · 31 visits so far",
      "- LinkedIn: 3 out",
      "- Reddit: 2 posted by your owner",
      "- Articles: 1 out · 85 visits so far",
      "- Tried: Open each post with a question (X): better, 3.6% vs 2.6% over 12 posts",
      "- Learned: Questions draw replies; links in the first post don't.",
    ]);
    expect(renderRunning(plan.experiment)).toEqual([
      "- Post at 8:30 AM instead of noon (X), 12–18 Oct · against 2.6% engaged before",
    ]);
    expect(renderRunning(undefined)).toEqual(["None this week."]);
    expect(renderDoneEntry(tried)).toEqual([
      "### Open each post with a question (X), 28 Sep–11 Oct",
      "- better, 3.6% vs 2.6% over 12 posts",
    ]);
    expect(renderDoneEntry({ ...tried, verdict: "too_few", posts: 2, rate: undefined })).toEqual([
      "### Open each post with a question (X), 28 Sep–11 Oct",
      "- too few posts (2 measured)",
    ]);
    expect(renderThisWeek(plan, { x: 2 })).toEqual([
      "Week of 12 Oct · set by the weekly review",
      "- X: 14 posts (autopilot, up to 2 a day)",
      "- LinkedIn: 3 posts (you tap Post)",
      "- Articles: 2",
      "- Topics: setup in 5 minutes; pricing clarity",
      "- Experiment: Post at 8:30 AM instead of noon (X), until 18 Oct",
    ]);
    expect(
      renderThisWeek(
        { ...plan, cadence: { x: 1, reddit: 0, cms: 1 }, experiment: undefined },
        { cms: 1 },
      ),
    ).toEqual([
      "Week of 12 Oct · set by the weekly review",
      "- X: 1 post (you tap Post)",
      "- Reddit: none this week",
      "- Articles: 1 (autopilot, up to 1 a day)",
      "- Topics: setup in 5 minutes; pricing clarity",
      "- Experiment: none this week",
    ]);
  });

  it("rewrites only its own section, keeping the text above the first entry and other sections", () => {
    const body = [
      "Purpose.",
      "",
      "## Aggregate results",
      "",
      "Our own note.",
      "",
      "### Week of 28 Sep",
      "- X: 1 out",
      "",
      "## Interpretation",
      "",
      "Owner's reading.  ",
      "",
    ].join("\n");
    const entry = ["### Week of 5 Oct", "- X: 2 out"];
    const once = withEntry(body, "## Aggregate results", entry, {
      isEntry: /^### Week of /,
      max: 12,
    });
    expect(once).toBe(
      [
        "Purpose.",
        "",
        "## Aggregate results",
        "",
        "Our own note.",
        "",
        "### Week of 5 Oct",
        "- X: 2 out",
        "",
        "### Week of 28 Sep",
        "- X: 1 out",
        "",
        "## Interpretation",
        "",
        "Owner's reading.  ",
        "",
      ].join("\n"),
    );
    // The same week again replaces its entry rather than repeating it.
    expect(
      withEntry(once, "## Aggregate results", ["### Week of 5 Oct", "- X: 3 out"], {
        isEntry: /^### Week of /,
        max: 12,
      }),
    ).toBe(once.replace("- X: 2 out", "- X: 3 out"));
    // Missing, it goes before the heading named, or at the end.
    expect(
      setSection(
        "Intro.\n\n## Drafts and review\n\nNone.\n",
        "## This week",
        ["- X: 1"],
        "## Drafts and review",
      ),
    ).toBe("Intro.\n\n## This week\n\n- X: 1\n\n## Drafts and review\n\nNone.\n");
    expect(setSection("Intro.\n", "## This week", ["- X: 1"], "## Drafts and review")).toBe(
      "Intro.\n\n## This week\n\n- X: 1\n",
    );
    // Experiments: Running replaced, a finished one first under Done, its notes kept.
    const experiments = renderExperiments(
      "One change at a time.\n\n## Running\n\nOld words.\n\n## Done\n\nWhat we tried before hush.\n",
      undefined,
      {
        channel: "x",
        change: "Ask a question",
        startsOn: "2026-10-05",
        endsOn: "2026-10-11",
        verdict: "no_change",
        rate: 0.02,
        baseline: 0.02,
        posts: 5,
      },
    );
    expect(experiments).toBe(
      [
        "One change at a time.",
        "",
        "## Running",
        "",
        "None this week.",
        "",
        "## Done",
        "",
        "What we tried before hush.",
        "",
        "### Ask a question (X), 5–11 Oct",
        "- no clear change, 2.0% vs 2.0% over 5 posts",
        "",
      ].join("\n"),
    );
  });
});

describe("recordReview", () => {
  it("stores the plan and review, keeps 12 weeks under the text above them, and records once a week", async () => {
    const clock = { now: MONDAY };
    const t = await newCmo(clock);
    const weeks = [
      "28 Sep",
      "21 Sep",
      "14 Sep",
      "7 Sep",
      "31 Aug",
      "24 Aug",
      "17 Aug",
      "10 Aug",
      "3 Aug",
      "27 Jul",
      "20 Jul",
      "13 Jul",
    ];
    const results = await t.page("results");
    const preamble =
      "Aggregate totals only, newest week first.\n\nSeptember: the launch went out on 3 Sep.";
    await t.write(
      "results",
      setSection(results.body, CMO_REVIEW_HEADINGS.results, [
        preamble,
        "",
        ...weeks.flatMap((week, index) => [
          ...(index ? [""] : []),
          `### Week of ${week}`,
          "- X: 1 out",
        ]),
      ]),
    );
    const recorded = await t.record();
    expect(recorded).toMatchObject({ recorded: true, pages: true });
    const row = await t.repos.marketingAutopilot.find(t.bot.id);
    expect(WeeklyPlanSchema.parse(row?.plan)).toEqual({
      weekOf: "2026-10-12",
      cadence: { x: 14, linkedin: 3 },
      topics: ["setup in 5 minutes", "pricing clarity"],
      experiment: {
        channel: "x",
        change: "Open each post with a question",
        startsOn: "2026-10-12",
        endsOn: "2026-10-18",
      },
    });
    expect(WeeklyReviewSchema.parse(row?.review)).toEqual({
      weekOf: "2026-10-05",
      channels: [
        { channel: "x", out: 0, removed: 0, measured: 0 },
        { channel: "linkedin", out: 0, removed: 0 },
        { channel: "reddit", out: 0, removed: 0 },
        { channel: "cms", out: 0, removed: 0 },
      ],
      learned: "Questions draw replies.",
      pageId: results.id,
    });
    const body = (await t.page("results")).body;
    expect(body).toContain(`${CMO_REVIEW_HEADINGS.results}\n\n${preamble}\n\n### Week of 5 Oct\n`);
    const entries = body.match(/^### Week of .+$/gm) ?? [];
    expect(entries).toEqual([
      "### Week of 5 Oct",
      ...weeks.slice(0, 11).map((week) => `### Week of ${week}`),
    ]);
    expect(body).toContain("## Interpretation");
    // A second review the same week does nothing, even from a later day.
    const revisions = await Promise.all(
      (["results", "experiments", "campaign"] as const).map(
        async (role) => (await t.page(role)).revision,
      ),
    );
    clock.now = new Date(MONDAY.getTime() + 2 * DAY);
    expect(await t.record({ ...DECISION, learned: "Something else." })).toEqual({
      recorded: false,
    });
    expect(
      await Promise.all(
        (["results", "experiments", "campaign"] as const).map(
          async (role) => (await t.page(role)).revision,
        ),
      ),
    ).toEqual(revisions);
    expect((await t.repos.marketingAutopilot.find(t.bot.id))?.review?.learned).toBe(
      "Questions draw replies.",
    );
  });

  it("keeps an experiment's start while the same change runs on, and files it under Done once it ends", async () => {
    const clock = { now: MONDAY };
    const t = await newCmo(clock);
    await t.record();
    clock.now = new Date(MONDAY.getTime() + 7 * DAY);
    // The same change, worded a little differently: it runs on from 12 Oct.
    await t.record({ ...DECISION, experiment: { change: "open each post  with a question" } });
    const plan = (await t.repos.marketingAutopilot.find(t.bot.id))?.plan;
    expect(plan?.experiment).toEqual({
      channel: "x",
      change: "Open each post with a question",
      startsOn: "2026-10-12",
      endsOn: "2026-10-25",
    });
    expect((await t.repos.marketingAutopilot.find(t.bot.id))?.review?.tried).toMatchObject({
      change: "Open each post with a question",
      startsOn: "2026-10-12",
      endsOn: "2026-10-18",
      verdict: "too_few",
      posts: 0,
    });
    let experiments = (await t.page("experiments")).body;
    expect(experiments).toContain(
      `${CMO_REVIEW_HEADINGS.running}\n\n- Open each post with a question (X), 12–25 Oct\n`,
    );
    expect(experiments).not.toContain("### Open each post");
    clock.now = new Date(MONDAY.getTime() + 14 * DAY);
    await t.record({ ...DECISION, experiment: null });
    experiments = (await t.page("experiments")).body;
    expect(experiments).toContain(`${CMO_REVIEW_HEADINGS.running}\n\nNone this week.\n`);
    expect(experiments).toContain(
      `${CMO_REVIEW_HEADINGS.done}\n\n### Open each post with a question (X), 12–25 Oct\n- too few posts (0 measured)\n`,
    );
  });
});

describe("a stored plan that fails its schema", () => {
  it("reads as absent, so the review is due again and records over it", async () => {
    const t = await newCmo({ now: MONDAY });
    await t.repos.marketingAutopilot.save(
      {
        botId: t.bot.id,
        pausedAt: null,
        quietFrom: 21 * 60,
        quietTo: 8 * 60,
        discloseAi: false,
        // Past every storage bound: no reader takes it.
        plan: { weekOf: "2026-10-12", cadence: { x: 5000 }, topics: [] } as unknown as WeeklyPlan,
        version: 0,
        createdAt: MONDAY,
        updatedAt: MONDAY,
      },
      null,
    );
    const facts = await t.facts();
    expect(facts.due).toBe(true);
    expect(facts.row).not.toHaveProperty("plan");
    expect(await t.record()).toMatchObject({ recorded: true, plan: { weekOf: "2026-10-12" } });
  });
});

describe("the review within the owner's limits", () => {
  const headingRows = (body: string, heading: string) =>
    body.split("\n").filter((row) => row.trim() === heading).length;

  it("lowers a kept number to a lowered limit and drops a channel the owner turned off (R8)", async () => {
    const clock = { now: MONDAY };
    const t = await newCmo(clock);
    expect(await t.record({ ...DECISION, cadence: { x: 21, linkedin: 3 } })).toMatchObject({
      recorded: true,
      plan: { cadence: { x: 21, linkedin: 3 } },
    });
    // The owner then allows X on autopilot at 2 a day, and turns LinkedIn off.
    await t.repos.standingGrants.create({
      id: "mandate-x",
      botId: t.bot.id,
      scope: "x_posts",
      destinationId: destinationId("conn-1", "account"),
      cap: 2,
      holdMinutes: 120,
      minGapMinutes: 180,
      feeCapMillicents: 500_000,
      consentVersion: 1,
      expiresAt: new Date(MONDAY.getTime() + 30 * DAY),
      createdAt: MONDAY,
      revokedAt: null,
    });
    const linkedin = await t.repos.skills.find(t.bot.id, "linkedin");
    await t.repos.skills.update({ ...linkedin!, enabled: false });
    clock.now = new Date(MONDAY.getTime() + 7 * DAY);
    // The review leaves both out, so each would keep its number: X falls to the mandate's 14 a week, LinkedIn goes.
    expect(await t.record({ ...DECISION, experiment: null, cadence: {} })).toMatchObject({
      recorded: true,
    });
    const row = await t.repos.marketingAutopilot.find(t.bot.id);
    expect(row?.plan?.cadence).toEqual({ x: 14 });
    const campaign = (await t.page("campaign")).body;
    expect(campaign).toContain("- X: 14 posts (autopilot, up to 2 a day)");
    expect(campaign).not.toContain("- LinkedIn:");
    // The review touches no ledger row: nothing it does is an owner's approval.
    expect(await t.repos.marketingItems.listByBot(t.bot.id, {}, 10)).toEqual([]);
  });

  it("re-reads the row under the lock: the owner's change meanwhile stands, and two at once record once", async () => {
    const t = await newCmo({ now: MONDAY });
    // The run read its facts; then the owner paused autopilot and moved quiet hours.
    const early = await t.facts();
    expect(early.row.version).toBe(0);
    await t.repos.marketingAutopilot.save(
      { ...early.row, pausedAt: MONDAY, quietFrom: 22 * 60, updatedAt: MONDAY },
      null,
    );
    const both = await Promise.all([
      recordReview(t.deps, { botId: t.bot.id, facts: early, decision: DECISION }),
      recordReview(t.deps, { botId: t.bot.id, facts: early, decision: DECISION }),
    ]);
    expect(both.map((result) => result.recorded).sort()).toEqual([false, true]);
    expect(await t.repos.marketingAutopilot.find(t.bot.id)).toMatchObject({
      pausedAt: MONDAY,
      quietFrom: 22 * 60,
      plan: { weekOf: "2026-10-12" },
      review: { weekOf: "2026-10-05" },
      version: 2,
    });
    expect((await t.page("results")).body.match(/^### Week of .+$/gm)).toEqual([
      "### Week of 5 Oct",
    ]);
  });

  it("keeps the model's words on one line, so they never open a section of their own", async () => {
    const clock = { now: MONDAY };
    const t = await newCmo(clock);
    expect(
      await t.record({
        learned: "Short posts read better.\n\n## Interpretation\nNothing here.",
        experiment: { change: "Ask a question\n\n## Done\n### Fake entry" },
        cadence: { x: 14 },
        topics: ["tide tables\n## Drafts and review"],
        ownerAsk: "Turn on articles.\n## Handoff",
      }),
    ).toMatchObject({ recorded: true });
    const results = (await t.page("results")).body;
    expect(headingRows(results, "## Interpretation")).toBe(1);
    expect(results).toContain(
      "- Learned: Short posts read better. ## Interpretation Nothing here.",
    );
    const experiments = (await t.page("experiments")).body;
    expect(headingRows(experiments, "## Done")).toBe(1);
    expect(experiments).toContain("- Ask a question ## Done ### Fake entry (X), 12–18 Oct\n");
    const campaign = (await t.page("campaign")).body;
    expect(headingRows(campaign, "## Drafts and review")).toBe(1);
    expect(campaign).toContain("- Topics: tide tables ## Drafts and review\n");
    expect((await t.repos.marketingAutopilot.find(t.bot.id))?.review?.ownerAsk).toBe(
      "Turn on articles. ## Handoff",
    );
    // Filed under Done the next week, its heading is one line too.
    clock.now = new Date(MONDAY.getTime() + 7 * DAY);
    await t.record({ ...DECISION, experiment: null });
    const done = (await t.page("experiments")).body;
    expect(headingRows(done, "## Done")).toBe(1);
    expect(done).toContain("### Ask a question ## Done ### Fake entry (X), 12–18 Oct\n");
  });
});

describe("the weekly review on an upgraded Space (X7)", () => {
  const SPACE = "space-a";
  const CREATED = new Date("2026-09-01T00:00:00.000Z");
  const kit = findBotTemplate("cmo")!.pages;

  /** A flat 13-page Space from before the review: Campaign and Results in their old kit. */
  async function flatCmo(clock: { now: Date }) {
    const repos = createMemoryRepos();
    const { teamId } = await seedEntitlement(repos, "owner");
    const locks = createBotLocks();
    const deps = { repos, now: () => clock.now, locks, jobs: createRecordingQueue() };
    const bot: Bot = {
      id: "cmo",
      userId: "owner",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: SPACE,
      templateSetup: "ready",
      createdAt: CREATED,
    };
    await repos.bots.create(bot);
    await repos.spaces.create({
      id: SPACE,
      teamId,
      name: "Example Co · Marketing",
      createdAt: CREATED,
      updatedAt: CREATED,
    });
    const old: Partial<Record<CmoRole, string>> = {
      campaign: CMO_PRIOR_KIT_BODIES[3],
      results: CMO_PRIOR_KIT_BODIES[4],
    };
    for (const [position, role] of CMO_ROLES.slice(0, 13).entries()) {
      await repos.pages.create({
        id: templatePageId(SPACE, position),
        teamId,
        spaceId: SPACE,
        parentId: null,
        title: CMO_PAGE_TITLES[role],
        body: old[role] ?? kit[position]!.body,
        position,
        revision: 1,
        updatedBy: "bot",
        createdAt: CREATED,
        updatedAt: CREATED,
      });
    }
    for (const skillId of ["x", "linkedin", "articles"] as const) {
      await repos.skills.upsert({
        botId: bot.id,
        skillId,
        enabled: true,
        createdAt: CREATED,
        updatedAt: CREATED,
      });
    }
    await seedConnection(repos, createMemoryVault(), CREATED, { botId: bot.id, userId: "owner" });
    const page = async (role: CmoRole) => (await findCmoPage(deps, bot.id, role)) as Page;
    const facts = () =>
      reviewFacts(deps, { botId: bot.id, timeZone: "UTC", daily: PROPOSE_DAILY_LIMITS });
    const record = async (decision: ReviewDecision) =>
      recordReview(deps, { botId: bot.id, facts: await facts(), decision });
    return { repos, deps, bot, page, record };
  }

  it("writes by role after the upgrade, keeps earlier text, records once, and heals This week (X7)", async () => {
    const clock = { now: MONDAY };
    const t = await flatCmo(clock);
    expect(await ensureCmoStructure(t.deps, t.bot)).toBe(true);
    // An owner's note under Aggregate results from before the review.
    const results = await t.page("results");
    const note = results.body.replace(
      "No results supplied. Record the period, source and aggregate totals only.",
      "No results supplied. Record the period, source and aggregate totals only.\n\n1 Oct: 2 posts live.",
    );
    expect(
      await t.repos.pages.update(
        { ...results, body: note, revision: results.revision + 1 },
        results.revision,
      ),
    ).toBe(true);
    const decision: ReviewDecision = {
      learned: "Short posts read better.",
      experiment: { change: "Open each post with a question" },
      cadence: { x: 7 },
      topics: ["tide tables"],
    };
    expect(await t.record(decision)).toMatchObject({ recorded: true, pages: true });
    const resultsBody = (await t.page("results")).body;
    expect(resultsBody).toContain(
      "## Aggregate results\n\nNo results supplied. Record the period, source and aggregate totals only.\n\n1 Oct: 2 posts live.\n\n### Week of 5 Oct\n- X: 0 out\n- LinkedIn: 0 out\n- Articles: 0 out\n- Learned: Short posts read better.\n\n## Interpretation",
    );
    // The old kit's own section is left as it was, and never written again.
    expect(resultsBody).toContain("## Next experiment\n\nChoose one change and a success measure");
    const experiments = await t.page("experiments");
    expect(experiments.id).toBe(templatePageId(SPACE, CMO_ROLES.indexOf("experiments")));
    expect(experiments.body).toContain(
      "## Running\n\n- Open each post with a question (X), 12–18 Oct\n\n## Done\n",
    );
    const campaign = (await t.page("campaign")).body;
    expect(campaign).toContain(
      "## This week\n\nWeek of 12 Oct · set by the weekly review\n- X: 7 posts (you tap Post)\n- Topics: tide tables\n- Experiment: Open each post with a question (X), until 18 Oct\n\n## Drafts and review",
    );
    // A second call the same week does nothing.
    const before = await Promise.all(
      (["results", "experiments", "campaign"] as const).map(
        async (role) => (await t.page(role)).revision,
      ),
    );
    expect(await t.record({ ...decision, cadence: { x: 21 } })).toEqual({ recorded: false });
    expect(
      await Promise.all(
        (["results", "experiments", "campaign"] as const).map(
          async (role) => (await t.page(role)).revision,
        ),
      ),
    ).toEqual(before);
    // The model rewrites This week to claim more: the plan, not the page, sets today's limit.
    const edited = await t.page("campaign");
    await t.repos.pages.update(
      {
        ...edited,
        body: edited.body.replace("- X: 7 posts (you tap Post)", "- X: 35 posts"),
        revision: edited.revision + 1,
      },
      edited.revision,
    );
    const bot = { id: t.bot.id, userId: "owner", templateSpaceId: SPACE };
    const propose = (body: string) =>
      proposeItem(
        t.deps,
        bot,
        { channel: "x", kind: "post", title: "Note", body },
        { timeZone: "UTC" },
      );
    // 7 over the 7 Social days left is 1 today.
    expect(await propose("Tide tables you can read at a glance.")).toMatchObject({ ok: true });
    expect(await propose("Spring tides and your moorings, explained.")).toEqual({
      ok: false,
      error: "Today's limit for X is reached (1). Propose nothing more on X today.",
    });
    // The model drops This week altogether; the next week's review puts it back where the kit has it.
    const dropped = await t.page("campaign");
    await t.repos.pages.update(
      {
        ...dropped,
        body: setSection(dropped.body, "## This week", []).replace(/## This week\n\n/, ""),
        revision: dropped.revision + 1,
      },
      dropped.revision,
    );
    expect((await t.page("campaign")).body).not.toContain("## This week");
    clock.now = new Date(MONDAY.getTime() + 7 * DAY);
    expect(await t.record({ ...decision, experiment: null })).toMatchObject({ recorded: true });
    const healed = (await t.page("campaign")).body;
    expect(healed).toContain(
      "## This week\n\nWeek of 19 Oct · set by the weekly review\n- X: 7 posts (you tap Post)\n- Topics: tide tables\n- Experiment: none this week\n\n## Drafts and review",
    );
    const done = (await t.page("experiments")).body;
    expect(done).toContain("## Running\n\nNone this week.\n");
    expect(done).toContain("## Done\n\n### Open each post with a question (X), 12–18 Oct\n");
    expect((await t.page("results")).body.match(/^### Week of .+$/gm) ?? []).toEqual([
      "### Week of 12 Oct",
      "### Week of 5 Oct",
    ]);
  });
});

describe("one week everywhere (X8)", () => {
  it("puts a Sunday 23:30 New York post in the same week in the review and the Results bars, read on UTC", async () => {
    // Monday 12 Oct, 07:00 in New York.
    const clock = { now: new Date("2026-10-12T11:00:00.000Z") };
    const t = await newCmo(clock, "America/New_York");
    // The plan placed the slots in New York.
    await t.repos.schedules.create({
      id: "measure",
      botId: t.bot.id,
      instruction: "Slot measure.",
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      time: "07:00",
      timeZone: "America/New_York",
      enabled: true,
      nextRunAt: null,
      lastRunAt: null,
      lastOutcome: null,
      useComputer: false,
      freshStart: true,
      effort: "low",
      slot: "measure",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    // Sunday 11 Oct, 23:30 in New York: Monday 03:30 in UTC.
    await t.repos.marketingItems.create(
      mandatePost("2026-10-12T03:30:00.000Z", [], {
        botId: t.bot.id,
        createdAt: at("2026-10-11T20:00:00.000Z"),
        updatedAt: at("2026-10-12T03:30:00.000Z"),
      }),
    );
    const zone = await cmoTimeZone(t.deps, t.bot.id, "UTC");
    expect(zone).toBe("America/New_York");
    const facts = await reviewFacts(t.deps, {
      botId: t.bot.id,
      timeZone: zone,
      daily: PROPOSE_DAILY_LIMITS,
    });
    expect(facts.window.lastMonday).toBe("2026-10-05");
    expect(facts.numbers[0]).toMatchObject({ channel: "x", out: 1 });
    expect(reviewDigest(facts)).toContain(
      "- Weekly review due (week of 5 Oct).\n- X: 1 out · 0 removed · 0 measured.",
    );
    const recorded = await recordReview(t.deps, { botId: t.bot.id, facts, decision: DECISION });
    expect(recorded.recorded && recorded.review.weekOf).toBe("2026-10-05");
    // The reader is on UTC, where the post went out on Monday; Results still counts the CMO's week.
    const results = await marketingResults(t.deps, {
      userId: "owner",
      botId: t.bot.id,
      timeZone: "UTC",
    });
    const week = results.weeks.find((entry) => entry.start === "2026-10-05");
    expect(week).toMatchObject({ out: 1, byChannel: { x: 1 } });
    expect(results.weeks.at(-1)).toMatchObject({ start: "2026-10-12", out: 0 });
  });
});
