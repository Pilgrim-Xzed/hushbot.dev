import { describe, expect, it } from "vitest";
import type * as z from "zod";
import type {
  MessageBlock,
  Plan,
  PlanId,
  WorkflowBlock,
  WorkflowPhase,
  WorkflowStep,
  WorkflowStepStatus,
} from "./index.js";
import {
  AccountNumberInput,
  AccountNumberSchema,
  appContract,
  archivedErrors,
  BOOT_STEP_IDS,
  BOT_CONTROL,
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BootProgressSchema,
  BotEventSchema,
  BotSchema,
  BrowserUrl,
  ChatPreviewSchema,
  CheckoutResultSchema,
  COMPUTER_HANDOFF_REASON_MAX_LENGTH,
  ComputerControlSchema,
  ComputerInputInput,
  ComputerStatusSchema,
  CreateBotInput,
  CreateBotSessionInput,
  CreateScheduleInput,
  EgressStateSchema,
  findPlan,
  formatDuration,
  isValidTimeZone,
  LIMITS,
  LiveEventSchema,
  LocalGrantStateSchema,
  limitErrors,
  MESSAGE_TEXT_MAX_LENGTH,
  MeSchema,
  MessageBlockSchema,
  MessageSchema,
  normalizeProductUrl,
  PAGE_AUTHORS,
  PAGE_BODY_MAX_LENGTH,
  PAGE_DEPTH_MAX,
  PAGE_SEARCH_QUERY_MAX_LENGTH,
  PAGE_SEARCH_RESULTS_MAX,
  PAGE_TITLE_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
  PageBodyInput,
  PageSchema,
  PageSummarySchema,
  PageTitleInput,
  PLAN_CURRENCY,
  PLAN_IDS,
  PLAN_TERMS,
  PLANS,
  PRODUCT_URL_MAX_LENGTH,
  productSiteHost,
  RUN_OUTCOMES,
  RUN_REASONS,
  RunSchema,
  runActiveErrors,
  runOutcomeLabel,
  SCHEDULE_DAYS,
  SCHEDULE_EFFORTS,
  SCHEDULE_INSTRUCTION_MAX_LENGTH,
  SCHEDULE_OPTION_DEFAULTS,
  SCHEDULE_OUTCOMES,
  SCHEDULES_PER_BOT_MAX,
  ScheduleDaysSchema,
  ScheduleEffortSchema,
  ScheduleSchema,
  SiteBlockSchema,
  SPACE_NAME_MAX_LENGTH,
  SPACES_PER_BOT_MAX,
  SpaceNameInput,
  SpaceSchema,
  STOP_STATES,
  STREAM_CURSORS_MAX,
  StreamCursorsInput,
  StreamFrameSchema,
  SUBSCRIPTION_REQUIRED_REASONS,
  SubscriptionRequiredReasonSchema,
  SubscriptionSchema,
  SystemStatusSchema,
  sendErrors,
  subscriptionErrors,
  TEAM_NAME_MAX_LENGTH,
  TERM_DAYS,
  TeamNameInput,
  TeamSchema,
  TimeOfDaySchema,
  TimeZoneSchema,
  TRANSIENT_EVENT_TYPES,
  termPrice,
  toolCallTally,
  toolLabel,
  UpdateScheduleInput,
  WORKFLOW_BRIEF_PHASE,
  WORKFLOW_ID_MAX_LENGTH,
  WORKFLOW_LABEL_MAX_LENGTH,
  WORKFLOW_PHASE_STATUSES,
  WORKFLOW_PHASE_TITLE_MAX_LENGTH,
  WORKFLOW_PHASES_MAX,
  WORKFLOW_SITE_PHASE,
  WORKFLOW_SITEMAP_STEP,
  WORKFLOW_STATUSES,
  WORKFLOW_STEP_STATUSES,
  WORKFLOW_STEPS_MAX,
  WorkflowBlockSchema,
  workflowSummary,
  YEAR_PRICE_MONTHS,
} from "./index.js";

/** The zod input schema a contract procedure validates with. */
function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}

describe("AccountNumberSchema", () => {
  it("accepts the canonical formatted form", () => {
    expect(AccountNumberSchema.parse("0123-4567-89AB-CDEF-GHJK-MNPQ")).toBe(
      "0123-4567-89AB-CDEF-GHJK-MNPQ",
    );
    expect(AccountNumberSchema.parse("ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ")).toBe(
      "ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ",
    );
  });

  it("rejects unformatted, lowercase, and confusable characters", () => {
    expect(AccountNumberSchema.safeParse("0123456789ABCDEFGHJKMNPQ").success).toBe(false);
    expect(AccountNumberSchema.safeParse("0123-4567-89ab-cdef-ghjk-mnpq").success).toBe(false);
    for (const confusable of ["I", "L", "O", "U"]) {
      const candidate = `012${confusable}-4567-89AB-CDEF-GHJK-MNPQ`;
      expect(AccountNumberSchema.safeParse(candidate).success).toBe(false);
    }
    expect(AccountNumberSchema.safeParse("0123-4567-89AB-CDEF-GHJK").success).toBe(false);
    expect(AccountNumberSchema.safeParse("").success).toBe(false);
  });
});

describe("AccountNumberInput", () => {
  it("trims and bounds raw login input", () => {
    expect(AccountNumberInput.parse("  0123-4567-89ab-cdef-ghjk-mnpq  ")).toBe(
      "0123-4567-89ab-cdef-ghjk-mnpq",
    );
    expect(AccountNumberInput.safeParse("   ").success).toBe(false);
    expect(AccountNumberInput.safeParse("x".repeat(65)).success).toBe(false);
  });
});

describe("CreateBotInput", () => {
  it("trims the name and enforces 1..64", () => {
    expect(CreateBotInput.parse({ name: "  Research  " })).toEqual({
      name: "Research",
      description: "",
      character: "hush",
    });
    expect(CreateBotInput.parse({ name: "a".repeat(BOT_NAME_MAX_LENGTH) })).toEqual({
      name: "a".repeat(BOT_NAME_MAX_LENGTH),
      description: "",
      character: "hush",
    });
    expect(CreateBotInput.safeParse({ name: "" }).success).toBe(false);
    expect(CreateBotInput.safeParse({ name: "   " }).success).toBe(false);
    expect(CreateBotInput.safeParse({ name: "a".repeat(BOT_NAME_MAX_LENGTH + 1) }).success).toBe(
      false,
    );
  });

  it("trims and bounds the description while preserving the character choice", () => {
    expect(
      CreateBotInput.parse({
        name: "Research",
        description: "  Find useful references.  ",
        character: "lens",
      }),
    ).toEqual({
      name: "Research",
      description: "Find useful references.",
      character: "lens",
    });
    expect(CreateBotInput.parse({ name: "Research", description: "   " }).description).toBe("");
    expect(
      CreateBotInput.parse({
        name: "Research",
        description: "x".repeat(BOT_DESCRIPTION_MAX_LENGTH),
      }).description,
    ).toHaveLength(BOT_DESCRIPTION_MAX_LENGTH);
    expect(
      CreateBotInput.safeParse({
        name: "Research",
        description: "x".repeat(BOT_DESCRIPTION_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it("accepts each character and rejects unsupported ones", () => {
    for (const character of ["hush", "lens", "scout", "patch"]) {
      expect(CreateBotInput.parse({ name: "Research", character }).character).toBe(character);
    }
    expect(CreateBotInput.safeParse({ name: "Research", character: "unknown" }).success).toBe(
      false,
    );
  });

  it("asks for the stored introduction only when told to, never with its text", () => {
    expect("introduce" in CreateBotInput.parse({ name: "Scout" })).toBe(false);
    expect(CreateBotInput.parse({ name: "Scout", character: "scout", introduce: true })).toEqual({
      name: "Scout",
      description: "",
      character: "scout",
      introduce: true,
    });
    expect(
      CreateBotInput.parse({ name: "Scout", introduce: true, introduction: "Hi, I'm Scout." }),
    ).toEqual({ name: "Scout", description: "", character: "hush", introduce: true });
    expect(CreateBotInput.safeParse({ name: "Scout", introduce: "yes" }).success).toBe(false);
  });
});

describe("CreateBotSessionInput", () => {
  it("accepts an opaque reply source as its own retry key, without a task or title override", () => {
    expect(
      CreateBotSessionInput.parse({ botId: "source", sourceMessageId: "reply" }),
    ).toMatchObject({ botId: "source", sourceMessageId: "reply" });
    for (const override of [
      { sourceMessageId: "" },
      { task: "Do a thing" },
      { name: "Chosen title" },
      { clientNonce: "retry" },
    ])
      expect(
        CreateBotSessionInput.safeParse({ botId: "source", sourceMessageId: "reply", ...override })
          .success,
      ).toBe(false);
  });
  it("requires a parent and a bounded named assignment without accepting machine overrides", () => {
    expect(
      CreateBotSessionInput.parse({
        botId: "parent",
        name: " Instagram ",
        task: " Draft three post ideas. ",
        computerType: "container",
      }),
    ).toEqual({ botId: "parent", name: "Instagram", task: "Draft three post ideas." });
    for (const input of [
      { botId: "", name: "Task", task: "Do a thing." },
      { botId: "parent", name: " ", task: "Do a thing." },
      { botId: "parent", name: "Task", task: " " },
      { botId: "parent", name: "Task", task: "x".repeat(4001) },
    ])
      expect(CreateBotSessionInput.safeParse(input).success).toBe(false);
  });
});

describe("BotSchema", () => {
  const wireBot = {
    id: "b1",
    name: "Research",
    description: "Find useful references.",
    character: "lens",
    createdAt: "2026-01-02T03:04:05.000Z",
  };

  it("parses a wire bot with an ISO createdAt", () => {
    expect(BotSchema.parse(wireBot)).toEqual(wireBot);
    expect(
      BotSchema.parse({ ...wireBot, createdAt: "2026-01-02T03:04:05.000+02:00" }).createdAt,
    ).toBe("2026-01-02T03:04:05.000+02:00");
  });

  it("never carries userId on the wire", () => {
    const parsed = BotSchema.parse({ ...wireBot, userId: "u1" });
    expect(parsed).toEqual(wireBot);
    expect("userId" in parsed).toBe(false);
  });

  it("rejects malformed bots", () => {
    expect(BotSchema.safeParse({ ...wireBot, createdAt: "yesterday" }).success).toBe(false);
    expect(BotSchema.safeParse({ ...wireBot, id: "" }).success).toBe(false);
    expect(BotSchema.safeParse({ ...wireBot, name: "" }).success).toBe(false);
    expect(BotSchema.safeParse({ ...wireBot, character: "unknown" }).success).toBe(false);
  });

  it("carries when a task session was archived, as an ISO moment", () => {
    expect(BotSchema.parse({ ...wireBot, archivedAt: "2026-01-03T00:00:00.000Z" }).archivedAt).toBe(
      "2026-01-03T00:00:00.000Z",
    );
    expect("archivedAt" in BotSchema.parse(wireBot)).toBe(false);
    expect(BotSchema.safeParse({ ...wireBot, archivedAt: "yesterday" }).success).toBe(false);
  });
});

describe("MessageSchema", () => {
  const botMessage = {
    id: "m1",
    seq: 2,
    role: "bot",
    blocks: [{ kind: "text", text: "Done." }],
    runId: "r1",
    createdAt: "2026-01-02T03:04:05.000Z",
  };

  it("carries each inference kind and leaves it absent when unset", () => {
    for (const inference of ["confidential", "standard"]) {
      expect(MessageSchema.parse({ ...botMessage, inference })).toEqual({
        ...botMessage,
        inference,
      });
    }
    const parsed = MessageSchema.parse(botMessage);
    expect(parsed).toEqual(botMessage);
    expect("inference" in parsed).toBe(false);
  });

  it("rejects unknown inference kinds", () => {
    for (const inference of ["verified", "Confidential", "", null]) {
      expect(MessageSchema.safeParse({ ...botMessage, inference }).success).toBe(false);
    }
  });

  it("carries why a silent scheduled occurrence said nothing, on a wordless reply too", () => {
    for (const outcome of ["nothing_due", "paused", "changed", "waiting_app"]) {
      const silent = { ...botMessage, blocks: [], outcome };
      expect(MessageSchema.parse(silent)).toEqual(silent);
    }
    expect("outcome" in MessageSchema.parse(botMessage)).toBe(false);
    for (const outcome of ["ran", "Nothing due.", "", null]) {
      expect(MessageSchema.safeParse({ ...botMessage, outcome }).success).toBe(false);
    }
  });

  it("carries the schedule that fired a user message and leaves it absent otherwise", () => {
    const scheduled = {
      id: "m3",
      seq: 3,
      role: "user",
      blocks: [{ kind: "text", text: "Check the news." }],
      runId: "r2",
      scheduleId: "s1",
      createdAt: "2026-01-02T09:00:00.000Z",
    };
    expect(MessageSchema.parse(scheduled)).toEqual(scheduled);
    expect("scheduleId" in MessageSchema.parse(botMessage)).toBe(false);
    for (const scheduleId of ["", null, 7]) {
      expect(MessageSchema.safeParse({ ...scheduled, scheduleId }).success).toBe(false);
    }
  });
});

describe("ChatPreviewSchema", () => {
  const preview = { botId: "b1", message: null, run: null, control: BOT_CONTROL };

  it("carries the chat's latest seq when the server tells it, and nothing otherwise", () => {
    expect(ChatPreviewSchema.parse({ ...preview, seq: 12 })).toEqual({ ...preview, seq: 12 });
    expect("seq" in ChatPreviewSchema.parse(preview)).toBe(false);
    expect(ChatPreviewSchema.safeParse({ ...preview, seq: 0 }).success).toBe(false);
  });

  it("carries each bot's desktop control, including a pending owner request", () => {
    expect(ChatPreviewSchema.parse(preview)).toEqual(preview);
    const needsYou = { holder: "bot", request: { reason: "Sign in to continue." } };
    expect(ChatPreviewSchema.parse({ ...preview, control: needsYou })).toEqual({
      ...preview,
      control: needsYou,
    });
  });

  it("requires a well-formed control", () => {
    expect(ChatPreviewSchema.safeParse({ botId: "b1", message: null, run: null }).success).toBe(
      false,
    );
    expect(
      ChatPreviewSchema.safeParse({ ...preview, control: { holder: "nobody", request: null } })
        .success,
    ).toBe(false);
    const reason = "x".repeat(COMPUTER_HANDOFF_REASON_MAX_LENGTH + 1);
    expect(
      ChatPreviewSchema.safeParse({ ...preview, control: { holder: "bot", request: { reason } } })
        .success,
    ).toBe(false);
  });
});

describe("MeSchema", () => {
  const me = {
    userId: "u1",
    createdAt: "2026-01-02T03:04:05.000Z",
    backupConfirmed: false,
    team: null,
    subscription: null,
  };

  it("parses a fresh account with no team or subscription", () => {
    expect(MeSchema.parse(me)).toEqual(me);
    expect(MeSchema.safeParse({ ...me, createdAt: "nope" }).success).toBe(false);
  });

  it("carries the team and subscription", () => {
    const full = {
      ...me,
      backupConfirmed: true,
      team: { id: "t1", name: "Quiet Harbor", createdAt: "2026-01-02T03:04:05.000Z" },
      subscription: {
        planId: "classified",
        term: "month",
        status: "active",
        currentPeriodEnd: "2026-02-01T03:04:05.000Z",
      },
    };
    expect(MeSchema.parse(full)).toEqual(full);
  });

  it("requires backupConfirmed, team and subscription to be present", () => {
    for (const key of ["backupConfirmed", "team", "subscription"] as const) {
      const { [key]: _omitted, ...rest } = me;
      expect(MeSchema.safeParse(rest).success).toBe(false);
    }
  });
});

describe("TeamNameInput", () => {
  it("trims and bounds team names", () => {
    expect(TeamNameInput.parse("  Night Shift  ")).toBe("Night Shift");
    expect(TeamNameInput.parse("a".repeat(TEAM_NAME_MAX_LENGTH))).toHaveLength(
      TEAM_NAME_MAX_LENGTH,
    );
    expect(TeamNameInput.safeParse("").success).toBe(false);
    expect(TeamNameInput.safeParse("   ").success).toBe(false);
    expect(TeamNameInput.safeParse("a".repeat(TEAM_NAME_MAX_LENGTH + 1)).success).toBe(false);
  });
});

describe("TeamSchema", () => {
  const team = { id: "t1", name: "Paper Lantern", createdAt: "2026-01-02T03:04:05.000Z" };

  it("parses a wire team and never carries ownerId", () => {
    expect(TeamSchema.parse(team)).toEqual(team);
    const parsed = TeamSchema.parse({ ...team, ownerId: "u1" });
    expect("ownerId" in parsed).toBe(false);
  });

  it("rejects malformed teams", () => {
    expect(TeamSchema.safeParse({ ...team, name: "" }).success).toBe(false);
    expect(
      TeamSchema.safeParse({ ...team, name: "a".repeat(TEAM_NAME_MAX_LENGTH + 1) }).success,
    ).toBe(false);
    expect(TeamSchema.safeParse({ ...team, createdAt: "today" }).success).toBe(false);
  });
});

describe("SubscriptionSchema", () => {
  const subscription = {
    planId: "top_secret",
    term: "year",
    status: "expired",
    currentPeriodEnd: "2026-02-01T00:00:00.000Z",
  };

  it("parses each plan, term and status", () => {
    expect(SubscriptionSchema.parse(subscription)).toEqual(subscription);
    for (const planId of PLAN_IDS) {
      expect(SubscriptionSchema.parse({ ...subscription, planId }).planId).toBe(planId);
    }
    for (const term of PLAN_TERMS) {
      expect(SubscriptionSchema.parse({ ...subscription, term }).term).toBe(term);
    }
    for (const status of ["active", "expired"]) {
      expect(SubscriptionSchema.parse({ ...subscription, status }).status).toBe(status);
    }
  });

  it("rejects unknown plans, terms and statuses", () => {
    expect(SubscriptionSchema.safeParse({ ...subscription, planId: "free" }).success).toBe(false);
    expect(SubscriptionSchema.safeParse({ ...subscription, term: "week" }).success).toBe(false);
    expect(SubscriptionSchema.safeParse({ ...subscription, status: "trial" }).success).toBe(false);
    expect(
      SubscriptionSchema.safeParse({ ...subscription, currentPeriodEnd: "soon" }).success,
    ).toBe(false);
  });

  it("never carries the team id or the billing provider", () => {
    const parsed = SubscriptionSchema.parse({ ...subscription, teamId: "t1", provider: "local" });
    expect("teamId" in parsed).toBe(false);
    expect("provider" in parsed).toBe(false);
  });
});

describe("SubscriptionRequiredReasonSchema", () => {
  it("accepts every reason and nothing else", () => {
    for (const reason of SUBSCRIPTION_REQUIRED_REASONS) {
      expect(SubscriptionRequiredReasonSchema.parse(reason)).toBe(reason);
    }
    expect(SubscriptionRequiredReasonSchema.safeParse("payment_failed").success).toBe(false);
  });
});

describe("CheckoutResultSchema", () => {
  it("accepts complete and a redirect with a URL", () => {
    expect(CheckoutResultSchema.parse({ status: "complete" })).toEqual({ status: "complete" });
    const redirect = { status: "redirect", url: "https://pay.example.test/checkout/1" };
    expect(CheckoutResultSchema.parse(redirect)).toEqual(redirect);
  });

  it("rejects a redirect without a valid URL and unknown statuses", () => {
    expect(CheckoutResultSchema.safeParse({ status: "redirect" }).success).toBe(false);
    expect(CheckoutResultSchema.safeParse({ status: "redirect", url: "nope" }).success).toBe(false);
    expect(CheckoutResultSchema.safeParse({ status: "pending" }).success).toBe(false);
  });
});

describe("plans", () => {
  it("lists the three clearance plans in ascending order", () => {
    expect(PLANS.map((plan) => plan.id)).toEqual([...PLAN_IDS]);
    expect(PLANS.map((plan) => plan.maxBots)).toEqual([1, 5, 20]);
    expect(PLANS.filter((plan) => plan.recommended).map((plan) => plan.id)).toEqual(["classified"]);
  });

  it("finds plans by id and throws on unknown ids", () => {
    for (const id of PLAN_IDS) expect(findPlan(id).id).toBe(id);
    expect(() => findPlan("free" as PlanId)).toThrow();
  });

  it("prices a term from the monthly price, with a year at ten months", () => {
    const priced: Plan = { ...findPlan("classified"), monthlyPrice: 12 };
    expect(termPrice(priced, "month")).toBe(12);
    expect(termPrice(priced, "year")).toBe(12 * YEAR_PRICE_MONTHS);
    expect(YEAR_PRICE_MONTHS).toBe(10);
    expect(PLANS.map((plan) => termPrice(plan, "month"))).toEqual([19, 49, 149]);
    expect(PLANS.map((plan) => termPrice(plan, "year"))).toEqual([190, 490, 1490]);
    expect(termPrice({ ...priced, monthlyPrice: null }, "month")).toBeNull();
  });

  it("lasts 30 days a month and 365 a year", () => {
    expect(TERM_DAYS).toEqual({ month: 30, year: 365 });
    expect(PLAN_CURRENCY).toBe("USD");
  });

  it("is importable as a zod-free subpath", async () => {
    const plans = await import("@hush/contracts/plans");
    expect(plans.PLANS).toBe(PLANS);
  });
});

describe("EgressStateSchema and the egress link", () => {
  it("carries no device id, link id or credential on the owner's state", () => {
    const parsed = EgressStateSchema.parse({ on: true, since: "2026-10-10T00:00:00.000Z" });
    expect(Object.keys(parsed).sort()).toEqual(["on", "since"]);
    expect(EgressStateSchema.safeParse({ on: true, since: null, deviceId: "d1" }).data).toEqual({
      on: true,
      since: null,
    });
  });

  it("records a switch of the owner's routing as a durable event", () => {
    const event = { type: "computer.egress", seq: 3, egress: { on: false, since: null } };
    expect(BotEventSchema.parse(event)).toEqual(event);
    expect(TRANSIENT_EVENT_TYPES.has("computer.egress")).toBe(false);
  });

  it("accepts workspace consent and shared-link bot membership without exposing credentials in state", () => {
    const input = appContract.computer.allowEgress["~orpc"].inputSchema;
    expect(
      input?.safeParse({ botId: "bot-1", deviceId: "device-1", scope: "workspace" }).success,
    ).toBe(true);
    expect(
      input?.safeParse({ botId: "bot-1", deviceId: "device-1", scope: "everyone" }).success,
    ).toBe(false);
    const parsed = EgressStateSchema.parse({
      on: false,
      since: null,
      scope: "workspace",
      deviceId: "device-1",
      linkId: "link-1",
    });
    expect(parsed).toEqual({ on: false, since: null, scope: "workspace" });
  });

  it("can initialize the workspace default before any bot exists", () => {
    const input = appContract.computer.initializeEgress["~orpc"].inputSchema;
    expect(input?.safeParse({ deviceId: "device-1" }).success).toBe(true);
    expect(input?.safeParse({}).success).toBe(false);
    expect(input?.safeParse({ deviceId: "" }).success).toBe(false);
  });

  it("accepts only well-formed link credentials", () => {
    const output = appContract.computer.egressLink["~orpc"].outputSchema;
    const link = {
      botId: "bot-1",
      link: "00000000-0000-4000-8000-000000000001",
      exp: 1_800_000_000,
      password: "a".repeat(64),
    };
    const relay = { host: "34.19.49.85", port: 443, fingerprint: "b".repeat(64) };
    expect(output?.safeParse({ relay, links: [link] }).success).toBe(true);
    expect(
      output?.safeParse({ relay, links: [{ ...link, botIds: ["bot-1", "bot-2"] }] }).success,
    ).toBe(true);
    expect(output?.safeParse({ relay, links: [{ ...link, botIds: [] }] }).success).toBe(false);
    expect(output?.safeParse({ relay: null, links: [] }).success).toBe(true);
    expect(
      output?.safeParse({ relay, links: [{ ...link, password: "A".repeat(64) }] }).success,
    ).toBe(false);
    expect(
      output?.safeParse({ relay: { ...relay, fingerprint: "c0:ff" }, links: [] }).success,
    ).toBe(false);
  });
});

describe("SystemStatusSchema", () => {
  const status = {
    modelConnected: true,
    model: "z-ai/glm-5.3-flash",
    computers: { cloud: "e2b", host: "macos", egress: true },
  };

  it("parses each cloud backend", () => {
    for (const cloud of ["e2b", "daytona", "none"]) {
      const parsed = SystemStatusSchema.parse({
        ...status,
        computers: { ...status.computers, cloud },
      });
      expect(parsed.computers.cloud).toBe(cloud);
    }
  });

  it("rejects unknown cloud backends", () => {
    for (const cloud of ["modal", "Daytona", "", "docker"]) {
      expect(
        SystemStatusSchema.safeParse({ ...status, computers: { ...status.computers, cloud } })
          .success,
      ).toBe(false);
    }
  });

  it("parses each host backend", () => {
    for (const host of ["macos", "none"]) {
      const parsed = SystemStatusSchema.parse({
        ...status,
        computers: { ...status.computers, host },
      });
      expect(parsed.computers.host).toBe(host);
    }
  });

  it("rejects unknown host backends and a missing host", () => {
    for (const host of ["windows", "linux", "MacOS", "docker", ""]) {
      expect(
        SystemStatusSchema.safeParse({ ...status, computers: { ...status.computers, host } })
          .success,
      ).toBe(false);
    }
    const { host: _host, ...withoutHost } = status.computers;
    expect(SystemStatusSchema.safeParse({ ...status, computers: withoutHost }).success).toBe(false);
  });
});

describe("ComputerStatusSchema", () => {
  const progress = {
    steps: [
      { id: "reserve", weight: 2, expectedMs: 1000 },
      { id: "boot", weight: 24, expectedMs: 18000 },
      { id: "verify", weight: 4, expectedMs: 3000 },
    ],
    active: 1,
    stepStartedAt: "2026-01-02T03:04:06.000Z",
    startedAt: "2026-01-02T03:04:05.000Z",
  };

  it("leaves progress absent when the provider reports none", () => {
    const parsed = ComputerStatusSchema.parse({ state: "starting" });
    expect(parsed).toEqual({ state: "starting" });
    expect("progress" in parsed).toBe(false);
  });

  it("carries boot progress", () => {
    expect(ComputerStatusSchema.parse({ state: "starting", progress })).toEqual({
      state: "starting",
      progress,
    });
  });

  it("knows every boot step id", () => {
    for (const id of BOOT_STEP_IDS) {
      const steps = [{ id, weight: 1, expectedMs: 1 }];
      expect(BootProgressSchema.safeParse({ ...progress, steps, active: 0 }).success).toBe(true);
    }
  });

  it("allows an active index past the last step; the web clamps it", () => {
    expect(BootProgressSchema.safeParse({ ...progress, active: 9 }).success).toBe(true);
  });

  it("rejects malformed progress", () => {
    const step = progress.steps[0]!;
    const invalid = [
      { ...progress, steps: [] },
      { ...progress, steps: [{ ...step, id: "provision" }] },
      { ...progress, steps: [{ ...step, id: "attest" }] },
      { ...progress, steps: [{ ...step, weight: 0 }] },
      { ...progress, steps: [{ ...step, expectedMs: 0 }] },
      { ...progress, steps: [{ ...step, expectedMs: 1.5 }] },
      { ...progress, active: -1 },
      { ...progress, active: 0.5 },
      { ...progress, stepStartedAt: "soon" },
      { ...progress, startedAt: "2026-01-02" },
    ];
    for (const candidate of invalid) {
      expect(BootProgressSchema.safeParse(candidate).success).toBe(false);
      expect(
        ComputerStatusSchema.safeParse({ state: "starting", progress: candidate }).success,
      ).toBe(false);
    }
  });

  it("strips anything beyond step ids, weights, durations and timestamps", () => {
    const parsed = ComputerStatusSchema.parse({
      state: "starting",
      progress: {
        ...progress,
        detail: "pulling registry.example/image",
        steps: progress.steps.map((step) => ({ ...step, name: "provider-stage", status: "ok" })),
      },
    });
    expect(parsed).toEqual({ state: "starting", progress });
  });
});

describe("computer surface", () => {
  it("defaults the input surface to own and accepts local", () => {
    const actions = [{ type: "move", x: 1, y: 2 }];
    expect(ComputerInputInput.parse({ botId: "b1", actions }).surface).toBe("own");
    expect(ComputerInputInput.parse({ botId: "b1", surface: "local", actions }).surface).toBe(
      "local",
    );
    expect(ComputerInputInput.safeParse({ botId: "b1", surface: "mac", actions }).success).toBe(
      false,
    );
  });

  it("takes an open address only when the computer would (control.py parse_url)", () => {
    for (const url of [
      "https://x.com/home",
      "http://example.test/a?b=c#d",
      "https://example.test/caf\u00e9",
      ` https://example.test/trimmed `,
    ])
      expect(BrowserUrl.safeParse(url).success, url).toBe(true);
    // Whitespace, control, format and separator characters, as the computer refuses them.
    for (const url of [
      "https://example.test/a b",
      "https://example.test/a\tb",
      "https://example.test/\u0085",
      "https://example.test/a\u200bb",
      "https://example.test/a\u2028b",
      "https://example.test/a\u00a0b",
      "https://example.test/a\ufeffb",
      "https://user:secret@example.test/",
      "javascript:alert(1)",
      "ftp://example.test/",
      `https://example.test/${"a".repeat(2048)}`,
    ])
      expect(BrowserUrl.safeParse(url).success, url).toBe(false);
  });

  it("defaults a stored computer event with no surface to own (backward-compatible)", () => {
    const parsed = BotEventSchema.parse({
      type: "computer.status",
      seq: 3,
      status: { state: "running" },
    });
    expect(parsed.type === "computer.status" && parsed.surface).toBe("own");
    const local = BotEventSchema.parse({
      type: "computer.control",
      seq: 4,
      surface: "local",
      control: BOT_CONTROL,
    });
    expect(local.type === "computer.control" && local.surface).toBe("local");
  });

  it("computer.control parses with and without notice, and rejects other notices", () => {
    expect(ComputerControlSchema.parse(BOT_CONTROL)).toEqual(BOT_CONTROL);
    for (const notice of ["sign-in-idle", "sign-in-ended"] as const) {
      const control = { ...BOT_CONTROL, notice };
      expect(ComputerControlSchema.parse(control)).toEqual(control);
      const event = { type: "computer.control", seq: 5, surface: "own", control };
      expect(BotEventSchema.parse(event)).toEqual(event);
    }
    expect(ComputerControlSchema.safeParse({ ...BOT_CONTROL, notice: "idle" }).success).toBe(false);
    expect(ComputerControlSchema.safeParse({ ...BOT_CONTROL, notice: null }).success).toBe(false);
  });
});

describe("space.changed event", () => {
  it("carries the space id only and is not transient", () => {
    const event = { type: "space.changed", seq: 9, spaceId: "sp1" };
    expect(BotEventSchema.parse(event)).toEqual(event);
    const parsed = BotEventSchema.parse({ ...event, title: "Recipes", body: "secret" });
    expect(parsed).toEqual(event);
    expect(TRANSIENT_EVENT_TYPES.has("space.changed")).toBe(false);
  });

  it("requires a stored seq and a space id", () => {
    expect(BotEventSchema.safeParse({ type: "space.changed", seq: 9 }).success).toBe(false);
    expect(BotEventSchema.safeParse({ type: "space.changed", seq: 9, spaceId: "" }).success).toBe(
      false,
    );
    expect(
      BotEventSchema.safeParse({ type: "space.changed", seq: 0, spaceId: "sp1" }).success,
    ).toBe(false);
  });
});

describe("toolLabel", () => {
  it("labels the space, skill and question tools and falls back to spaced names", () => {
    expect(toolLabel("spaces_list")).toBe("List spaces");
    expect(toolLabel("pages_search")).toBe("Search pages");
    expect(toolLabel("page_read")).toBe("Read page");
    expect(toolLabel("page_write")).toBe("Write page");
    expect(toolLabel("space_create")).toBe("Create space");
    expect(toolLabel("skill_read")).toBe("Read skill");
    expect(toolLabel("ask")).toBe("Ask");
    expect(toolLabel("some_new_tool")).toBe("some new tool");
  });
});

describe("TimeOfDaySchema", () => {
  it("accepts 24-hour HH:MM", () => {
    for (const time of ["00:00", "07:30", "09:05", "12:00", "19:59", "23:59"]) {
      expect(TimeOfDaySchema.parse(time)).toBe(time);
    }
  });

  it("rejects anything else", () => {
    for (const time of [
      "24:00",
      "9:00",
      "09:5",
      "12:60",
      "1200",
      "09:00:00",
      " 09:00",
      "09:00 ",
      "9am",
      "ab:cd",
      "",
    ]) {
      expect(TimeOfDaySchema.safeParse(time).success).toBe(false);
    }
  });
});

describe("TimeZoneSchema", () => {
  it("accepts IANA zones", () => {
    for (const zone of [
      "UTC",
      "Europe/London",
      "America/New_York",
      "Asia/Kolkata",
      "Pacific/Chatham",
    ]) {
      expect(isValidTimeZone(zone)).toBe(true);
      expect(TimeZoneSchema.parse(zone)).toBe(zone);
    }
  });

  it("rejects unknown, empty and oversized zones", () => {
    for (const zone of ["Mars/Olympus_Mons", "Not a zone", "Europe/"]) {
      expect(isValidTimeZone(zone)).toBe(false);
      expect(TimeZoneSchema.safeParse(zone).success).toBe(false);
    }
    expect(TimeZoneSchema.safeParse("").success).toBe(false);
    expect(TimeZoneSchema.safeParse(`Europe/${"x".repeat(64)}`).success).toBe(false);
  });
});

describe("ScheduleDaysSchema", () => {
  it("accepts any non-empty set of days", () => {
    expect(ScheduleDaysSchema.parse(["mon", "wed", "fri"])).toEqual(["mon", "wed", "fri"]);
    expect(ScheduleDaysSchema.parse([...SCHEDULE_DAYS])).toEqual(SCHEDULE_DAYS);
    expect(ScheduleDaysSchema.parse(["sun", "mon"])).toEqual(["sun", "mon"]);
  });

  it("rejects empty, repeated and unknown days", () => {
    for (const days of [
      [],
      ["mon", "mon"],
      [...SCHEDULE_DAYS, "mon"],
      ["monday"],
      ["Mon"],
      "mon",
    ]) {
      expect(ScheduleDaysSchema.safeParse(days).success).toBe(false);
    }
  });
});

describe("schedule inputs", () => {
  const create = {
    botId: "b1",
    instruction: "  Summarize my inbox.  ",
    days: ["mon", "tue", "wed", "thu", "fri"],
    time: "09:00",
    timeZone: "Europe/London",
  };

  it("caps the instruction like a message", () => {
    expect(SCHEDULES_PER_BOT_MAX).toBe(10);
    expect(SCHEDULE_INSTRUCTION_MAX_LENGTH).toBe(MESSAGE_TEXT_MAX_LENGTH);
  });

  it("trims the instruction and enables by default", () => {
    expect(CreateScheduleInput.parse(create)).toEqual({
      ...create,
      instruction: "Summarize my inbox.",
      enabled: true,
      useComputer: true,
      freshStart: false,
      effort: "medium",
    });
    expect(CreateScheduleInput.parse({ ...create, enabled: false }).enabled).toBe(false);
  });

  it("defaults the run options to its own computer, the chat's history and medium effort", () => {
    expect(SCHEDULE_EFFORTS).toEqual(["low", "medium", "high"]);
    expect(SCHEDULE_OPTION_DEFAULTS).toEqual({
      useComputer: true,
      freshStart: false,
      effort: "medium",
    });
    expect(CreateScheduleInput.parse(create)).toMatchObject(SCHEDULE_OPTION_DEFAULTS);
    const chosen = { useComputer: false, freshStart: true, effort: "high" };
    expect(CreateScheduleInput.parse({ ...create, ...chosen })).toMatchObject(chosen);
    for (const effort of SCHEDULE_EFFORTS) {
      expect(ScheduleEffortSchema.parse(effort)).toBe(effort);
      expect(CreateScheduleInput.parse({ ...create, effort }).effort).toBe(effort);
    }
    for (const bad of [
      { useComputer: "yes" },
      { useComputer: null },
      { freshStart: 1 },
      { effort: "max" },
      { effort: "Medium" },
      { effort: null },
    ]) {
      expect(CreateScheduleInput.safeParse({ ...create, ...bad }).success).toBe(false);
    }
  });

  it("rejects a blank or oversized instruction and bad recurrences", () => {
    const max = "x".repeat(SCHEDULE_INSTRUCTION_MAX_LENGTH);
    expect(CreateScheduleInput.parse({ ...create, instruction: max }).instruction).toBe(max);
    for (const bad of [
      { instruction: "   " },
      { instruction: `${max}x` },
      { days: [] },
      { days: ["mon", "mon"] },
      { time: "9:00" },
      { timeZone: "Mars/Olympus_Mons" },
      { botId: "" },
    ]) {
      expect(CreateScheduleInput.safeParse({ ...create, ...bad }).success).toBe(false);
    }
    for (const field of ["instruction", "days", "time", "timeZone"] as const) {
      const { [field]: _, ...missing } = create;
      expect(CreateScheduleInput.safeParse(missing).success).toBe(false);
    }
  });

  it("updates only the fields given, validated the same way", () => {
    const target = { botId: "b1", scheduleId: "s1" };
    expect(UpdateScheduleInput.parse(target)).toEqual(target);
    expect(UpdateScheduleInput.parse({ ...target, enabled: false, time: "07:30" })).toEqual({
      ...target,
      enabled: false,
      time: "07:30",
    });
    expect(UpdateScheduleInput.parse({ ...target, instruction: " Hi " }).instruction).toBe("Hi");
    const options = { useComputer: false, freshStart: true, effort: "low" };
    expect(UpdateScheduleInput.parse({ ...target, ...options })).toEqual({ ...target, ...options });
    const parsed = UpdateScheduleInput.parse({ ...target, effort: "high" });
    expect("useComputer" in parsed).toBe(false);
    expect("freshStart" in parsed).toBe(false);
    for (const bad of [
      { instruction: "" },
      { days: [] },
      { days: ["sun", "sun"] },
      { time: "24:00" },
      { timeZone: "" },
      { timeZone: "Nowhere/Land" },
      { enabled: "yes" },
      { useComputer: "no" },
      { freshStart: null },
      { effort: "extreme" },
    ]) {
      expect(UpdateScheduleInput.safeParse({ ...target, ...bad }).success).toBe(false);
    }
    expect(UpdateScheduleInput.safeParse({ botId: "b1" }).success).toBe(false);
  });
});

describe("ScheduleSchema", () => {
  const schedule = {
    id: "s1",
    instruction: "Summarize my inbox.",
    days: ["mon", "wed", "fri"],
    time: "07:30",
    timeZone: "Asia/Kolkata",
    enabled: true,
    nextRunAt: "2026-01-05T02:00:00.000Z",
    lastRunAt: null,
    lastOutcome: null,
    useComputer: true,
    freshStart: false,
    effort: "medium",
    createdAt: "2026-01-02T03:04:05.000Z",
    updatedAt: "2026-01-02T03:04:05.000Z",
  };

  it("parses a wire schedule with every outcome, and no next run while off", () => {
    expect(ScheduleSchema.parse(schedule)).toEqual(schedule);
    expect(ScheduleSchema.parse({ ...schedule, enabled: false, nextRunAt: null }).nextRunAt).toBe(
      null,
    );
    for (const lastOutcome of SCHEDULE_OUTCOMES) {
      const ran = { ...schedule, lastRunAt: "2026-01-02T02:00:00.000Z", lastOutcome };
      expect(ScheduleSchema.parse(ran)).toEqual(ran);
    }
  });

  it("carries the run options, every effort included", () => {
    for (const effort of SCHEDULE_EFFORTS) {
      const chosen = { ...schedule, useComputer: false, freshStart: true, effort };
      expect(ScheduleSchema.parse(chosen)).toEqual(chosen);
    }
    for (const field of ["useComputer", "freshStart", "effort"] as const) {
      const { [field]: _, ...missing } = schedule;
      expect(ScheduleSchema.safeParse(missing).success).toBe(false);
    }
  });

  it("never carries botId or userId on the wire", () => {
    const parsed = ScheduleSchema.parse({ ...schedule, botId: "b1", userId: "u1" });
    expect("botId" in parsed).toBe(false);
    expect("userId" in parsed).toBe(false);
  });

  it("rejects unknown outcomes and malformed times", () => {
    for (const bad of [
      { lastOutcome: "skipped" },
      { effort: "max" },
      { useComputer: "true" },
      { time: "7:30" },
      { days: ["someday"] },
      { nextRunAt: "tomorrow" },
      { updatedAt: undefined },
    ]) {
      expect(ScheduleSchema.safeParse({ ...schedule, ...bad }).success).toBe(false);
    }
  });
});

describe("space inputs", () => {
  it("states the caps", () => {
    expect(SPACES_PER_BOT_MAX).toBe(20);
    expect(PAGES_PER_SPACE_MAX).toBe(200);
    expect(PAGE_DEPTH_MAX).toBe(4);
    expect(PAGE_AUTHORS).toEqual(["owner", "bot"]);
  });

  it("trims and bounds space names and page titles", () => {
    expect(SpaceNameInput.parse("  Notes  ")).toBe("Notes");
    expect(SpaceNameInput.safeParse("   ").success).toBe(false);
    expect(SpaceNameInput.safeParse("x".repeat(SPACE_NAME_MAX_LENGTH)).success).toBe(true);
    expect(SpaceNameInput.safeParse("x".repeat(SPACE_NAME_MAX_LENGTH + 1)).success).toBe(false);
    expect(PageTitleInput.parse(" Recipes ")).toBe("Recipes");
    expect(PageTitleInput.safeParse("").success).toBe(false);
    expect(PageTitleInput.safeParse("x".repeat(PAGE_TITLE_MAX_LENGTH)).success).toBe(true);
    expect(PageTitleInput.safeParse("x".repeat(PAGE_TITLE_MAX_LENGTH + 1)).success).toBe(false);
  });

  it("keeps page bodies verbatim, empty allowed, up to the cap", () => {
    expect(PageBodyInput.parse("")).toBe("");
    expect(PageBodyInput.parse("  # Title\n\n- item  ")).toBe("  # Title\n\n- item  ");
    expect(PageBodyInput.safeParse("x".repeat(PAGE_BODY_MAX_LENGTH)).success).toBe(true);
    expect(PageBodyInput.safeParse("x".repeat(PAGE_BODY_MAX_LENGTH + 1)).success).toBe(false);
  });
});

describe("SpaceSchema and PageSchema", () => {
  const space = {
    id: "sp1",
    name: "Notes",
    pageCount: 0,
    createdAt: "2026-01-02T03:04:05.000Z",
    updatedAt: "2026-01-02T03:04:05.000Z",
  };
  const summary = {
    id: "p1",
    spaceId: "sp1",
    parentId: null,
    title: "Recipes",
    position: 0,
    revision: 1,
    updatedBy: "owner",
    updatedAt: "2026-01-02T03:04:05.000Z",
  };

  it("parses wire spaces and pages without botId", () => {
    expect(SpaceSchema.parse(space)).toEqual(space);
    expect("botId" in SpaceSchema.parse({ ...space, botId: "b1" })).toBe(false);
    expect(PageSummarySchema.parse(summary)).toEqual(summary);
    const child = { ...summary, id: "p2", parentId: "p1", revision: 3, updatedBy: "bot" };
    expect(PageSummarySchema.parse(child)).toEqual(child);
    const page = { ...summary, body: "- [ ] eggs" };
    expect(PageSchema.parse(page)).toEqual(page);
    expect("botId" in PageSchema.parse({ ...page, botId: "b1" })).toBe(false);
  });

  it("keeps bodies out of summaries and requires one on pages", () => {
    expect("body" in PageSummarySchema.parse({ ...summary, body: "secret" })).toBe(false);
    expect(PageSchema.safeParse(summary).success).toBe(false);
  });

  it("rejects malformed counts, positions, revisions and authors", () => {
    for (const pageCount of [-1, 1.5]) {
      expect(SpaceSchema.safeParse({ ...space, pageCount }).success).toBe(false);
    }
    for (const bad of [
      { revision: 0 },
      { revision: 1.5 },
      { position: -1 },
      { updatedBy: "system" },
      { parentId: "" },
      { parentId: undefined },
    ]) {
      expect(PageSummarySchema.safeParse({ ...summary, ...bad }).success).toBe(false);
    }
  });
});

describe("page procedure inputs", () => {
  const page = { spaceId: "sp1", pageId: "p1" };

  it("creates a root page with an empty body by default", () => {
    const create = inputOf(appContract.pages.create);
    expect(create.parse({ spaceId: "sp1", title: " Ideas " })).toEqual({
      spaceId: "sp1",
      parentId: null,
      title: "Ideas",
      body: "",
    });
    expect(create.safeParse({ spaceId: "sp1", title: "" }).success).toBe(false);
    expect(create.safeParse({ title: "Ideas" }).success).toBe(false);
  });

  it("requires a revision of at least 1 on update", () => {
    const update = inputOf(appContract.pages.update);
    expect(update.parse({ ...page, revision: 2, body: "new" })).toEqual({
      ...page,
      revision: 2,
      body: "new",
    });
    for (const revision of [0, -1, 1.5, "2", undefined]) {
      expect(update.safeParse({ ...page, revision, body: "new" }).success).toBe(false);
    }
    expect(update.safeParse({ ...page, revision: 1, title: " " }).success).toBe(false);
    expect(
      update.safeParse({ ...page, revision: 1, body: "x".repeat(PAGE_BODY_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it("moves to an explicit parent (null for root) at a non-negative index", () => {
    const move = inputOf(appContract.pages.move);
    expect(move.parse({ ...page, parentId: null, index: 0 })).toEqual({
      ...page,
      parentId: null,
      index: 0,
    });
    expect(move.safeParse({ ...page, index: 0 }).success).toBe(false);
    for (const index of [-1, 0.5]) {
      expect(move.safeParse({ ...page, parentId: "p2", index }).success).toBe(false);
    }
  });

  it("uses workspace credentials instead of a caller-selected bot or team", () => {
    expect(inputOf(appContract.spaces.list).parse({})).toEqual({});
    expect(
      inputOf(appContract.spaces.create).parse({
        name: "Notes",
        botId: "other-bot",
        teamId: "other-team",
      }),
    ).toEqual({ name: "Notes" });
    expect(inputOf(appContract.spaces.rename).parse({ spaceId: "sp1", name: "A" })).toEqual({
      spaceId: "sp1",
      name: "A",
    });
    expect(inputOf(appContract.pages.get).parse({ spaceId: "sp1", pageId: "p1" })).toEqual({
      spaceId: "sp1",
      pageId: "p1",
    });
    expect(inputOf(appContract.pages.get).safeParse({ pageId: "p1" }).success).toBe(false);
    expect(inputOf(appContract.pages.get).safeParse({ spaceId: "sp1" }).success).toBe(false);
    // Schedules still belong to a specific bot.
    expect(inputOf(appContract.schedules.delete).parse({ botId: "b1", scheduleId: "s1" })).toEqual({
      botId: "b1",
      scheduleId: "s1",
    });
    expect(inputOf(appContract.schedules.delete).safeParse({ scheduleId: "s1" }).success).toBe(
      false,
    );
  });

  it("lists every workspace page without a bot or space selector", () => {
    const all = inputOf(appContract.pages.all);
    expect(all.parse({})).toEqual({});
    expect(all.parse({ botId: "b1", teamId: "other-team", spaceId: "sp1" })).toEqual({});
  });

  it("searches with a trimmed, non-blank, bounded query", () => {
    expect(PAGE_SEARCH_QUERY_MAX_LENGTH).toBe(200);
    expect(PAGE_SEARCH_RESULTS_MAX).toBe(50);
    const search = inputOf(appContract.pages.search);
    expect(search.parse({ query: "  eggs  " })).toEqual({
      query: "eggs",
    });
    const max = "x".repeat(PAGE_SEARCH_QUERY_MAX_LENGTH);
    expect(search.parse({ query: max })).toEqual({ query: max });
    for (const query of ["", "   ", `${max}x`, undefined, 7]) {
      expect(search.safeParse({ query }).success).toBe(false);
    }
  });
});

describe("LocalGrantStateSchema", () => {
  it("carries connected and since but never a device id or hostname", () => {
    const connected = { connected: true, since: "2026-01-02T03:04:05.000Z" };
    expect(LocalGrantStateSchema.parse(connected)).toEqual(connected);
    expect(LocalGrantStateSchema.parse({ connected: false, since: null })).toEqual({
      connected: false,
      since: null,
    });
    const parsed = LocalGrantStateSchema.parse({
      connected: true,
      since: null,
      deviceId: "d1",
      host: "SAEED.local",
    });
    expect("deviceId" in parsed).toBe(false);
    expect("host" in parsed).toBe(false);
  });
});

describe("appContract", () => {
  it("exposes the procedures", () => {
    expect(Object.keys(appContract)).toEqual([
      "agentMail",
      "agentCards",
      "health",
      "auth",
      "channels",
      "gather",
      "teams",
      "billing",
      "bots",
      "chat",
      "events",
      "computer",
      "schedules",
      "items",
      "feed",
      "autopilot",
      "coding",
      "seo",
      "marketingSpace",
      "connections",
      "grants",
      "spaces",
      "pages",
      "skills",
      "rules",
      "system",
    ]);
    expect(Object.keys(appContract.items)).toEqual([
      "list",
      "markPosted",
      "dismiss",
      "retry",
      "approve",
      "edit",
      "stop",
      "postNow",
      "takeDown",
    ]);
    expect(Object.keys(appContract.autopilot)).toEqual([
      "get",
      "allow",
      "set",
      "pause",
      "resume",
      "turnOff",
    ]);
    expect(Object.keys(appContract.marketingSpace)).toEqual(["get"]);
    expect(Object.keys(appContract.connections)).toEqual([
      "list",
      "begin",
      "connectToken",
      "check",
      "revoke",
      "destinations",
    ]);
    expect(Object.keys(appContract.grants)).toEqual(["list", "revoke"]);
    expect(Object.keys(appContract.feed)).toEqual(["get"]);
    expect(Object.keys(appContract.health)).toEqual(["ping"]);
    expect(Object.keys(appContract.auth)).toEqual([
      "onboard",
      "login",
      "logout",
      "me",
      "confirmBackup",
    ]);
    expect(Object.keys(appContract.channels)).toEqual([
      "list",
      "create",
      "get",
      "messages",
      "send",
    ]);
    expect(Object.keys(appContract.teams)).toEqual([
      "create",
      "list",
      "get",
      "rename",
      "createInvite",
      "revokeInvite",
      "join",
      "removeMember",
      "leave",
    ]);
    expect(Object.keys(appContract.billing)).toEqual(["subscribe"]);
    expect(Object.keys(appContract.bots)).toEqual([
      "list",
      "workspaceAssistant",
      "create",
      "retryTemplateSetup",
      "createSession",
      "archive",
      "restore",
      "rename",
    ]);
    expect(Object.keys(appContract.chat)).toEqual(["previews", "get", "send", "stop"]);
    expect(Object.keys(appContract.events)).toEqual(["subscribe"]);
    expect(Object.keys(appContract.computer)).toEqual([
      "status",
      "start",
      "openApp",
      "openRequestedApp",
      "openPost",
      "takeOver",
      "returnControl",
      "finishSignIn",
      "input",
      "restart",
      "signOutAll",
      "reset",
      "allowLocal",
      "revokeLocal",
      "initializeEgress",
      "allowEgress",
      "revokeEgress",
      "egressLink",
    ]);
    expect(Object.keys(appContract.schedules)).toEqual([
      "list",
      "create",
      "update",
      "delete",
      "runNow",
    ]);
    expect(Object.keys(appContract.spaces)).toEqual(["list", "create", "rename", "delete"]);
    expect(Object.keys(appContract.pages)).toEqual([
      "list",
      "all",
      "search",
      "get",
      "create",
      "update",
      "move",
      "delete",
    ]);
    expect(Object.keys(appContract.skills)).toEqual(["list", "add", "update", "remove"]);
    expect(Object.keys(appContract.system)).toEqual(["status"]);
  });

  it("declares the typed 402 only on gated procedures", () => {
    const errorMap = (procedure: unknown) =>
      (procedure as { "~orpc": { errorMap: Record<string, unknown> } })["~orpc"].errorMap;
    for (const gated of [
      appContract.bots.create,
      appContract.bots.workspaceAssistant,
      appContract.computer.start,
      appContract.schedules.update,
    ]) {
      expect(errorMap(gated)).toEqual(subscriptionErrors);
    }
    expect(errorMap(appContract.schedules.create)).toEqual({
      ...subscriptionErrors,
      ...limitErrors,
    });
    expect(errorMap(appContract.chat.send)).toEqual({
      ...subscriptionErrors,
      ...sendErrors,
      ...archivedErrors,
    });
    expect(errorMap(appContract.schedules.runNow)).toEqual({
      ...subscriptionErrors,
      ...archivedErrors,
    });
    // Archive is never plan-gated (the owner may always shelve a task); restore is, like a new one.
    expect(errorMap(appContract.bots.archive)).toEqual({
      ...runActiveErrors,
      NOT_FOUND: { status: 404, message: "Bot not found" },
    });
    expect(errorMap(appContract.bots.restore)).toEqual({
      ...subscriptionErrors,
      ...limitErrors,
      NOT_FOUND: { status: 404, message: "Bot not found" },
    });
    for (const capped of [
      appContract.spaces.create,
      appContract.pages.create,
      appContract.pages.move,
      appContract.skills.add,
    ]) {
      expect(errorMap(capped)).toEqual(limitErrors);
    }
    for (const open of [
      appContract.bots.list,
      appContract.chat.get,
      appContract.events.subscribe,
      appContract.computer.status,
      appContract.computer.takeOver,
      appContract.computer.finishSignIn,
      appContract.schedules.list,
      appContract.schedules.delete,
      appContract.spaces.list,
      appContract.spaces.rename,
      appContract.spaces.delete,
      appContract.pages.list,
      appContract.pages.all,
      appContract.pages.search,
      appContract.pages.get,
      appContract.pages.update,
      appContract.pages.delete,
      appContract.skills.list,
      appContract.skills.update,
      appContract.skills.remove,
    ]) {
      expect(errorMap(open)).toEqual({});
    }
    expect(subscriptionErrors.SUBSCRIPTION_REQUIRED.status).toBe(402);
    const data = subscriptionErrors.SUBSCRIPTION_REQUIRED.data;
    expect(data.parse({ reason: "bot_limit" })).toEqual({ reason: "bot_limit" });
    expect(data.safeParse({ reason: "nope" }).success).toBe(false);
  });

  it("declares a typed 409 that names the reached limit", () => {
    expect(LIMITS).toEqual(["schedules", "spaces", "pages", "depth", "sessions", "rules"]);
    expect(limitErrors.LIMIT_REACHED.status).toBe(409);
    const data = limitErrors.LIMIT_REACHED.data;
    for (const limit of LIMITS) {
      expect(data.parse({ limit })).toEqual({ limit });
    }
    expect(data.safeParse({ limit: "bots" }).success).toBe(false);
    expect(data.safeParse({}).success).toBe(false);
  });

  it("declares typed 409s a client can tell apart", () => {
    expect(Object.keys(sendErrors)).toEqual(["RUN_ACTIVE", "SEND_MISMATCH"]);
    expect(sendErrors.RUN_ACTIVE).toBe(runActiveErrors.RUN_ACTIVE);
    for (const error of [
      sendErrors.RUN_ACTIVE,
      sendErrors.SEND_MISMATCH,
      archivedErrors.ARCHIVED,
    ]) {
      expect(error.status).toBe(409);
      expect("data" in error).toBe(false);
      expect(error.message).not.toMatch(/[{%]/);
    }
  });

  it("chat.send's answer reads from an older server too", () => {
    const output = appContract.chat.send["~orpc"].outputSchema;
    const older = output?.safeParse({ runId: "r1" });
    expect(older?.success).toBe(true);
    expect(older?.data).toEqual({ runId: "r1" });
    expect(older?.data && "messageId" in older.data).toBe(false);
    expect(older?.data && "replayed" in older.data).toBe(false);
    const replay = { runId: "r1", messageId: "m1", replayed: true };
    expect(output?.parse(replay)).toEqual(replay);
    expect(output?.safeParse({ ...replay, replayed: "yes" }).success).toBe(false);
  });

  it("chat.stop reports a state beside ok and declares the bot can be missing", () => {
    const output = appContract.chat.stop["~orpc"].outputSchema;
    const settling = { ok: true, state: "stopping", runId: "r1" };
    expect(output?.parse(settling)).toEqual(settling);
    expect(output?.parse({ ok: true, state: "idle" })).toEqual({ ok: true, state: "idle" });
    expect(output?.parse({ ok: true, state: "stopped", runId: "r1" })).toEqual({
      ok: true,
      state: "stopped",
      runId: "r1",
    });
    expect(output?.safeParse({ ok: true, state: "done" }).success).toBe(false);
    expect(output?.safeParse({ ok: true }).success).toBe(false);
    const errorMap = (appContract.chat.stop as unknown as { "~orpc": { errorMap: unknown } })[
      "~orpc"
    ].errorMap;
    expect(errorMap).toEqual({ NOT_FOUND: { status: 404, message: "Bot not found" } });
    expect(Object.keys(appContract.chat)).toEqual(["previews", "get", "send", "stop"]);
  });
});

describe("reply blocks and live events", () => {
  it("orders prose and tool calls as blocks with ids, never tool arguments", () => {
    const tool = { kind: "tool", id: "b2", name: "shell", callId: "c1", status: "running" };
    expect(
      MessageBlockSchema.parse({ ...tool, input: { command: "rm -rf" }, output: "x" }),
    ).toEqual(tool);
    expect(
      MessageBlockSchema.parse({ kind: "text", id: "b1", text: "Hi", status: "streaming" }),
    ).toEqual({ kind: "text", id: "b1", text: "Hi", status: "streaming" });
    // Messages written before blocks had ids still parse.
    expect(MessageBlockSchema.parse({ kind: "text", text: "old" })).toEqual({
      kind: "text",
      text: "old",
    });
    expect(MessageBlockSchema.safeParse({ ...tool, id: "" }).success).toBe(false);
    expect(MessageBlockSchema.safeParse({ ...tool, status: "pending" }).success).toBe(false);
  });

  it("keeps streamed text out of the durable event log", () => {
    const names = BotEventSchema.options.map((option) => option.shape.type.value);
    expect(names).toEqual([
      "run.started",
      "message.created",
      "message.updated",
      "run.completed",
      "run.failed",
      "run.cancelled",
      "run.stopping",
      "computer.status",
      "computer.control",
      "computer.action",
      "space.changed",
      "coding.changed",
      "computer.egress",
    ]);
    expect(
      BotEventSchema.safeParse({ type: "progress", seq: 1, runId: "r1", delta: "x" }).success,
    ).toBe(false);
    expect([...TRANSIENT_EVENT_TYPES]).toEqual(["computer.action"]);
  });

  it("addresses every live event to its run, message and block", () => {
    const delta = { type: "block.delta", runId: "r1", messageId: "m1", blockId: "b1", delta: "He" };
    expect(LiveEventSchema.parse(delta)).toEqual(delta);
    expect(LiveEventSchema.safeParse({ ...delta, blockId: undefined }).success).toBe(false);
    expect(LiveEventSchema.safeParse({ ...delta, seq: 3 }).success).toBe(true);
    expect("seq" in LiveEventSchema.parse({ ...delta, seq: 3 })).toBe(false);
    const retry = {
      type: "run.retry",
      runId: "r1",
      attempt: 2,
      nextAt: "2026-01-02T03:04:05.000Z",
    };
    expect(LiveEventSchema.parse(retry)).toEqual(retry);
    expect(LiveEventSchema.safeParse({ ...retry, attempt: 0 }).success).toBe(false);
  });

  it("frames one account stream with per-bot cursors", () => {
    expect(StreamFrameSchema.parse({ kind: "connected" })).toEqual({ kind: "connected" });
    const frame = {
      kind: "event",
      botId: "bot-1",
      event: { type: "run.started", seq: 4, runId: "r1" },
    };
    expect(StreamFrameSchema.parse(frame)).toEqual(frame);
    expect(StreamFrameSchema.safeParse({ kind: "event", event: frame.event }).success).toBe(false);
    expect(StreamCursorsInput.safeParse({ "bot-1": 4, "bot-2": 0 }).success).toBe(true);
    expect(StreamCursorsInput.safeParse({ "bot-1": -1 }).success).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: STREAM_CURSORS_MAX + 1 }, (_, i) => [`bot-${i}`, 0]),
    );
    expect(StreamCursorsInput.safeParse(many).success).toBe(false);
  });
});

describe("run outcomes", () => {
  const ISO = "2026-01-02T03:04:05.000Z";
  const run = { id: "r1", status: "done", createdAt: ISO } as const;

  it("a run carries its outcome and stop request; terminal events carry the outcome", () => {
    const concluded = {
      ...run,
      outcome: "incomplete",
      reason: "budget_exhausted",
      stopRequestedAt: ISO,
    };
    expect(RunSchema.parse(concluded)).toEqual(concluded);
    const plain = RunSchema.parse(run);
    expect("outcome" in plain).toBe(false);
    expect("reason" in plain).toBe(false);
    expect("stopRequestedAt" in plain).toBe(false);
    expect(RunSchema.safeParse({ ...run, outcome: "done" }).success).toBe(false);
    expect(RunSchema.safeParse({ ...run, reason: "finished" }).success).toBe(false);
    expect(RunSchema.safeParse({ ...run, stopRequestedAt: "yesterday" }).success).toBe(false);

    for (const event of [
      { type: "run.completed", seq: 1, runId: "r1", outcome: "achieved", reason: "reply" },
      { type: "run.cancelled", seq: 2, runId: "r1", outcome: "stopped", reason: "owner_stop" },
      {
        type: "run.cancelled",
        seq: 3,
        runId: "r1",
        outcome: "incomplete",
        reason: "process_restart",
      },
      {
        type: "run.failed",
        seq: 4,
        runId: "r1",
        error: "Model request failed",
        outcome: "failed",
        reason: "provider",
      },
      { type: "run.completed", seq: 5, runId: "r1" },
    ]) {
      expect(BotEventSchema.parse(event)).toEqual(event);
    }
    expect(
      BotEventSchema.safeParse({ type: "run.completed", seq: 1, runId: "r1", outcome: "done" })
        .success,
    ).toBe(false);

    const stopping = { type: "run.stopping", seq: 1, runId: "r1" };
    expect(BotEventSchema.parse(stopping)).toEqual(stopping);
    expect(BotEventSchema.safeParse({ type: "run.stopping", seq: 1 }).success).toBe(false);

    expect(RUN_OUTCOMES).toEqual(["achieved", "awaiting_input", "incomplete", "stopped", "failed"]);
    expect(RUN_REASONS).toEqual([
      "reply",
      "check",
      "silent",
      "question",
      "review",
      "app_request",
      "human_check",
      "budget_exhausted",
      "empty_answer",
      "unverified",
      "process_restart",
      "owner_stop",
      "parent_stop",
      "paused",
      "runtime_outdated",
      "provider",
      "tool",
      "entitlement",
      "internal",
    ]);
    expect(RUN_REASONS).toHaveLength(19);
    expect(STOP_STATES).toEqual(["idle", "stopping", "stopped"]);
  });

  it("runOutcomeLabel says how a run ended, and nothing for a result that speaks for itself", () => {
    const label = (
      outcome: (typeof RUN_OUTCOMES)[number] | undefined,
      reason?: (typeof RUN_REASONS)[number],
      status: "queued" | "running" | "done" | "failed" | "cancelled" = "done",
    ) => runOutcomeLabel({ status, outcome, reason });

    for (const reason of ["reply", "check", "silent"] as const) {
      expect(label("achieved", reason)).toBe("");
    }
    for (const reason of ["question", "review", "app_request", "human_check"] as const) {
      expect(label("awaiting_input", reason)).toBe("Waiting for you");
    }
    expect(label("incomplete", "budget_exhausted")).toBe("Step limit reached");
    expect(label("incomplete", "empty_answer")).toBe("Ended without a reply");
    expect(label("incomplete", "unverified")).toBe("Not verified");
    expect(label("incomplete", "process_restart", "cancelled")).toBe("Interrupted by a restart");
    for (const reason of ["owner_stop", "parent_stop", "paused"] as const) {
      expect(label("stopped", reason, "cancelled")).toBe("Stopped");
    }
    for (const reason of ["provider", "entitlement", "internal", "tool"] as const) {
      expect(label("failed", reason, "failed")).toBe("Something went wrong");
    }

    const stopped = { status: "cancelled", outcome: "stopped", reason: "owner_stop" } as const;
    expect(runOutcomeLabel(stopped, { finished: 2, interrupted: 1 })).toBe(
      "Stopped · 2 finished, 1 interrupted",
    );
    expect(runOutcomeLabel(stopped, { finished: 2, interrupted: 0 })).toBe("Stopped · 2 finished");
    expect(runOutcomeLabel(stopped, { finished: 0, interrupted: 1 })).toBe(
      "Stopped · 1 interrupted",
    );
    expect(runOutcomeLabel(stopped, { finished: 0, interrupted: 0 })).toBe("Stopped");

    // A run from before outcomes: unknown, never achieved.
    expect(label(undefined, undefined, "done")).toBe("");
    expect(runOutcomeLabel({ status: "cancelled" }, { finished: 2, interrupted: 1 })).toBe(
      "Stopped",
    );
    expect(label(undefined, undefined, "failed")).toBe("Something went wrong");
    expect(label(undefined, undefined, "running")).toBe("");
    expect(label(undefined, undefined, "queued")).toBe("");
  });

  it("toolCallTally counts tool blocks only", () => {
    const tool = (id: string, status: "running" | "complete" | "error" | "stopped") =>
      ({ kind: "tool", id, name: "shell", callId: id, status }) as const;
    const blocks: MessageBlock[] = [
      tool("b1", "complete"),
      tool("b2", "error"),
      tool("b3", "stopped"),
      tool("b4", "running"),
      { kind: "text", id: "b5", text: "Hi", status: "done" },
    ];
    expect(toolCallTally(blocks)).toEqual({ finished: 2, interrupted: 1 });
    expect(toolCallTally([])).toEqual({ finished: 0, interrupted: 0 });
  });
});

describe("site blocks", () => {
  const site = { kind: "site", id: "site", url: "https://acme.example/" };

  it("is the owner's message: the canonical address, nothing else", () => {
    expect(SiteBlockSchema.parse(site)).toEqual(site);
    expect(MessageBlockSchema.parse({ ...site, text: "Research my product website" })).toEqual(
      site,
    );
    expect(MessageBlockSchema.parse({ kind: "site", url: "https://example.com/pricing" })).toEqual({
      kind: "site",
      url: "https://example.com/pricing",
    });
    const message = {
      id: "m1",
      seq: 3,
      role: "user",
      blocks: [site],
      runId: "r1",
      createdAt: "2026-01-02T03:04:05.000Z",
    };
    expect(MessageSchema.parse(message)).toEqual(message);
  });

  it("stores only what normalizeProductUrl returns, in fixed words when it refuses", () => {
    for (const url of [
      "acme.example",
      "https://Acme.example/",
      "https://acme.example/?utm_source=x",
      "https://acme.example/#top",
      "https://user:secret@acme.example/",
      "http://localhost/",
      "http://127.0.0.1/",
      "",
      `https://acme.example/${"a".repeat(PRODUCT_URL_MAX_LENGTH)}`,
    ]) {
      const result = SiteBlockSchema.safeParse({ ...site, url });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
    }
    expect(
      SiteBlockSchema.safeParse({ ...site, url: "https://user:secret@acme.example/" }).error
        ?.issues[0]?.message,
    ).toBe("Use a public website address.");
    const cleaned = normalizeProductUrl("https://acme.example/?utm_source=x")!;
    expect(SiteBlockSchema.parse({ ...site, url: cleaned }).url).toBe("https://acme.example/");
  });

  it("is named by its host in the chat", () => {
    expect(productSiteHost(site.url)).toBe("acme.example");
    expect(productSiteHost("https://example.com/pricing")).toBe("example.com/pricing");
  });
});

describe("workflow blocks", () => {
  const step = (
    id: string,
    label: string,
    status: WorkflowStepStatus = "done",
    extra: Partial<WorkflowStep> = {},
  ): WorkflowStep => ({
    id,
    label,
    status,
    durationMs: 700,
    ...extra,
  });
  const sitePhase: WorkflowPhase = {
    ...WORKFLOW_SITE_PHASE,
    status: "done",
    durationMs: 4200,
    steps: [
      step(WORKFLOW_SITEMAP_STEP.id, WORKFLOW_SITEMAP_STEP.label, "done", {
        detail: "12 pages listed",
      }),
      step("p1", "/", "done", { detail: "Acme - Sell more" }),
      step("p2", "/pricing", "done", { detail: "Pricing" }),
      step("p3", "/about", "error"),
    ],
  };
  const briefPhase: WorkflowPhase = {
    ...WORKFLOW_BRIEF_PHASE,
    status: "running",
    steps: [step("t1", "Reading the playbook"), step("t2", "Writing the brief", "running")],
  };
  const workflow: WorkflowBlock = {
    kind: "workflow",
    id: "workflow",
    title: "acme.example",
    status: "running",
    phases: [sitePhase, briefPhase],
  };

  it("names its phases, steps and bounds", () => {
    expect(WORKFLOW_PHASES_MAX).toBe(8);
    expect(WORKFLOW_STEPS_MAX).toBe(40);
    expect(WORKFLOW_ID_MAX_LENGTH).toBe(32);
    expect(WORKFLOW_LABEL_MAX_LENGTH).toBe(80);
    expect(WORKFLOW_PHASE_TITLE_MAX_LENGTH).toBe(40);
    expect(WORKFLOW_STATUSES).toEqual(["running", "done", "failed", "stopped"]);
    expect(WORKFLOW_PHASE_STATUSES).toEqual(["pending", "running", "done", "failed"]);
    expect(WORKFLOW_STEP_STATUSES).toEqual(["pending", "running", "done", "error"]);
    expect(WORKFLOW_SITE_PHASE).toEqual({ id: "site", title: "Site" });
    expect(WORKFLOW_BRIEF_PHASE).toEqual({ id: "brief", title: "Brief" });
    expect(WORKFLOW_SITEMAP_STEP).toEqual({ id: "sitemap", label: "Sitemap" });
  });

  it("is a bot message block that stores and streams like any other", () => {
    expect(WorkflowBlockSchema.parse(workflow)).toEqual(workflow);
    expect(MessageBlockSchema.parse(workflow)).toEqual(workflow);
    const settled = {
      ...workflow,
      status: "done",
      durationMs: 72_000,
      phases: [sitePhase, { ...briefPhase, status: "done", durationMs: 67_800 }],
    };
    expect(MessageBlockSchema.parse(settled)).toEqual(settled);
    const live = { type: "block.updated", runId: "r1", messageId: "m1", block: workflow };
    expect(LiveEventSchema.parse(live)).toEqual(live);
    const message = {
      id: "m2",
      seq: 4,
      role: "bot",
      blocks: [workflow, { kind: "text", id: "b1", text: "Here is the brief.", status: "done" }],
      runId: "r1",
      createdAt: "2026-01-02T03:04:05.000Z",
    };
    expect(MessageSchema.parse(message)).toEqual(message);
  });

  it("holds no more than the card can show, and no step without a label", () => {
    const steps = (count: number) =>
      Array.from({ length: count }, (_, index) => step(`s${index}`, `/page-${index}`));
    const phases = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `phase-${index}`,
        title: `Phase ${index}`,
        status: "pending",
        steps: [],
      }));
    expect(
      WorkflowBlockSchema.safeParse({ ...workflow, phases: phases(WORKFLOW_PHASES_MAX) }).success,
    ).toBe(true);
    expect(
      WorkflowBlockSchema.safeParse({ ...workflow, phases: phases(WORKFLOW_PHASES_MAX + 1) })
        .success,
    ).toBe(false);
    const withSteps = (count: number) => ({
      ...workflow,
      phases: [{ ...sitePhase, steps: steps(count) }],
    });
    expect(WorkflowBlockSchema.safeParse(withSteps(WORKFLOW_STEPS_MAX)).success).toBe(true);
    expect(WorkflowBlockSchema.safeParse(withSteps(WORKFLOW_STEPS_MAX + 1)).success).toBe(false);
    const withStep = (change: object) => ({
      ...workflow,
      phases: [{ ...sitePhase, steps: [{ ...sitePhase.steps[1], ...change }] }],
    });
    expect(
      WorkflowBlockSchema.safeParse(withStep({ label: "l".repeat(WORKFLOW_LABEL_MAX_LENGTH) }))
        .success,
    ).toBe(true);
    expect(
      WorkflowBlockSchema.safeParse(
        withStep({ detail: "d".repeat(WORKFLOW_LABEL_MAX_LENGTH), durationMs: 0 }),
      ).success,
    ).toBe(true);
    expect(WorkflowBlockSchema.safeParse(withStep({ detail: "" })).success).toBe(true);
    for (const bad of [
      { label: "" },
      { label: "l".repeat(WORKFLOW_LABEL_MAX_LENGTH + 1) },
      { detail: "d".repeat(WORKFLOW_LABEL_MAX_LENGTH + 1) },
      { id: "" },
      { id: "i".repeat(WORKFLOW_ID_MAX_LENGTH + 1) },
      { status: "complete" },
      { status: "stopped" },
      { durationMs: -1 },
      { durationMs: 1.5 },
    ]) {
      expect(WorkflowBlockSchema.safeParse(withStep(bad)).success).toBe(false);
    }
    for (const bad of [
      { title: "" },
      { title: "t".repeat(WORKFLOW_LABEL_MAX_LENGTH + 1) },
      { status: "pending" },
      { status: "error" },
      { id: "" },
      { durationMs: -1 },
      { phases: [{ ...sitePhase, title: "t".repeat(WORKFLOW_PHASE_TITLE_MAX_LENGTH + 1) }] },
      { phases: [{ ...sitePhase, status: "stopped" }] },
      { phases: [{ ...sitePhase, status: "error" }] },
      { phases: [{ ...sitePhase, id: "" }] },
    ]) {
      expect(WorkflowBlockSchema.safeParse({ ...workflow, ...bad }).success).toBe(false);
    }
  });

  it("carries page paths and titles, never tool arguments, results or page text", () => {
    const parsed = WorkflowBlockSchema.parse({
      ...workflow,
      input: { url: "https://acme.example/" },
      phases: [
        {
          ...sitePhase,
          reason: "timeout",
          steps: sitePhase.steps.map((s) => ({ ...s, text: "page body", error: "ECONNRESET" })),
        },
      ],
    });
    expect(parsed).toEqual({ ...workflow, phases: [sitePhase] });
  });

  it("sums up what was read, honestly counting only the pages that completed", () => {
    const done: WorkflowBlock = { ...workflow, status: "done", durationMs: 72_000 };
    expect(workflowSummary(done, "acme.example")).toBe("Read acme.example · 2 pages · 1m 12s");
    expect(workflowSummary(done)).toBe("Read acme.example · 2 pages · 1m 12s");
    expect(workflowSummary({ ...done, durationMs: undefined })).toBe("Read acme.example · 2 pages");
    const onePage = {
      ...done,
      phases: [{ ...sitePhase, steps: sitePhase.steps.slice(0, 2) }, briefPhase],
    };
    expect(workflowSummary(onePage)).toBe("Read acme.example · 1 page · 1m 12s");
    const noPages = {
      ...done,
      phases: [
        { ...sitePhase, steps: sitePhase.steps.map((s) => ({ ...s, status: "error" as const })) },
        briefPhase,
      ],
    };
    expect(workflowSummary(noPages)).toBe("Couldn't read acme.example · 1m 12s");
    // The sitemap step is not a page: listing one reads nothing.
    const sitemapOnly = { ...done, phases: [{ ...sitePhase, steps: sitePhase.steps.slice(0, 1) }] };
    expect(workflowSummary(sitemapOnly)).toBe("Couldn't read acme.example · 1m 12s");
    // Without a Site phase the server never tried, so it claims nothing about pages.
    expect(workflowSummary({ ...done, phases: [briefPhase] })).toBe("Read acme.example · 1m 12s");
  });

  it("says where it stands while running and how it ended otherwise", () => {
    expect(workflowSummary(workflow)).toBe("Reading acme.example…");
    expect(workflowSummary(workflow, "example.com/pricing")).toBe("Reading example.com/pricing…");
    expect(workflowSummary({ ...workflow, status: "failed", durationMs: 9_000 })).toBe(
      "Stopped before the brief",
    );
    expect(workflowSummary({ ...workflow, status: "stopped", durationMs: 9_000 })).toBe("Stopped");
  });
});

describe("formatDuration", () => {
  it("shows tenths under ten seconds, whole seconds under a minute, then minutes", () => {
    expect(formatDuration(0)).toBe("0.0s");
    expect(formatDuration(49)).toBe("0.0s");
    expect(formatDuration(750)).toBe("0.8s");
    expect(formatDuration(4_200)).toBe("4.2s");
    expect(formatDuration(9_949)).toBe("9.9s");
    expect(formatDuration(9_950)).toBe("10s");
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(59_400)).toBe("59s");
    expect(formatDuration(59_500)).toBe("1m");
    expect(formatDuration(72_000)).toBe("1m 12s");
    expect(formatDuration(120_000)).toBe("2m");
    expect(formatDuration(3_725_000)).toBe("62m 5s");
  });

  it("treats a missing or impossible duration as none", () => {
    expect(formatDuration(-5)).toBe("0.0s");
    expect(formatDuration(Number.NaN)).toBe("0.0s");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0.0s");
  });
});
