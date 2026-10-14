import { describe, expect, it } from "vitest";
import type * as z from "zod";
import { CONSENT_VERSION } from "./autopilot.js";
import type { AutopilotRow, AutopilotView } from "./autopilot-contract.js";
import {
  AllowAutopilotInput,
  AUTOPILOT_ROW_STATES,
  AutopilotViewSchema,
  autopilotErrors,
  MandateRequestSchema,
  PauseAutopilotInput,
  ResumeAutopilotInput,
  SetAutopilotInput,
  TurnOffAutopilotInput,
} from "./autopilot-contract.js";
import { CMO_SLOT_IDS } from "./cmo-slots.js";
import { appContract } from "./rpc.js";

function inputOf(procedure: unknown) {
  return (procedure as { "~orpc": { inputSchema: z.ZodType } })["~orpc"].inputSchema;
}
function outputOf(procedure: unknown) {
  return (procedure as { "~orpc": { outputSchema: z.ZodType } })["~orpc"].outputSchema;
}
function errorsOf(procedure: unknown) {
  return (procedure as { "~orpc": { errorMap: Record<string, unknown> } })["~orpc"].errorMap;
}
const issuePaths = (result: z.ZodSafeParseResult<unknown>) =>
  result.success ? [] : result.error.issues.map((issue) => issue.path);

it("keeps publishing and all-work pause explicit and disallows a mixed resume", () => {
  expect(PauseAutopilotInput.parse({ botId: "b" })).toEqual({ botId: "b" });
  expect(PauseAutopilotInput.parse({ botId: "b", work: "all" })).toEqual({
    botId: "b",
    work: "all",
  });
  expect(
    ResumeAutopilotInput.safeParse({ botId: "b", work: "all", scope: "x_posts" }).success,
  ).toBe(false);
  expect(ResumeAutopilotInput.parse({ botId: "b", work: "all" }).work).toBe("all");
});

const AT = "2026-10-12T09:00:00.000Z";
const x = {
  scope: "x_posts",
  destinationId: "conn-x:x",
  cap: 2,
  holdMinutes: 120,
  feeCapMillicents: 500_000,
} as const;
const articles = {
  scope: "cms_publish",
  destinationId: "conn-blog:blog",
  cap: 1,
  holdMinutes: 240,
} as const;

const row: AutopilotRow = {
  scope: "x_posts",
  state: "on",
  destinations: [{ id: "conn-x:x", name: "X", connectedAt: AT }],
  otherDestinations: 0,
  mandate: {
    id: "grant-x",
    botId: "bot-1",
    scope: "x_posts",
    destinationId: "conn-x:x",
    cap: 2,
    expiresAt: "2026-11-11T09:00:00.000Z",
    createdAt: AT,
    revokedAt: null,
    holdMinutes: 120,
    minGapMinutes: 180,
    feeCapMillicents: 500_000,
    consentVersion: 1,
  },
  sentToday: 1,
  queued: 1,
  nextAt: "2026-10-12T14:30:00.000Z",
  spentMillicents: 21_000,
  sent30d: 12,
  removed30d: 0,
  firstPostNeeded: false,
  streak: 3,
};
const view: AutopilotView = {
  settings: {
    quietFrom: 1260,
    quietTo: 480,
    timeZone: "America/New_York",
    discloseAi: false,
    version: 2,
  },
  rows: [row],
  blocked: [],
};

describe("mandate requests", () => {
  it("accepts each channel within its rules", () => {
    expect(MandateRequestSchema.parse(x)).toEqual(x);
    expect(MandateRequestSchema.parse(articles)).toEqual(articles);
    expect(MandateRequestSchema.parse({ ...x, cap: 5, holdMinutes: 30 }).cap).toBe(5);
    expect(MandateRequestSchema.parse({ ...articles, cap: 2, holdMinutes: 1440 }).cap).toBe(2);
  });

  it("refuses a cap over the most, a wait off the list, and a fee limit on the wrong channel", () => {
    expect(issuePaths(MandateRequestSchema.safeParse({ ...x, cap: 6 }))).toEqual([["cap"]]);
    expect(issuePaths(MandateRequestSchema.safeParse({ ...articles, cap: 3 }))).toEqual([["cap"]]);
    expect(issuePaths(MandateRequestSchema.safeParse({ ...x, cap: 0 }))).toEqual([["cap"]]);
    expect(issuePaths(MandateRequestSchema.safeParse({ ...x, holdMinutes: 90 }))).toEqual([
      ["holdMinutes"],
    ]);
    expect(issuePaths(MandateRequestSchema.safeParse({ ...articles, holdMinutes: 30 }))).toEqual([
      ["holdMinutes"],
    ]);
    expect(
      issuePaths(MandateRequestSchema.safeParse({ ...articles, feeCapMillicents: 500_000 })),
    ).toEqual([["feeCapMillicents"]]);
    const { feeCapMillicents: _fee, ...noFee } = x;
    expect(issuePaths(MandateRequestSchema.safeParse(noFee))).toEqual([["feeCapMillicents"]]);
    expect(issuePaths(MandateRequestSchema.safeParse({ ...x, feeCapMillicents: 300_000 }))).toEqual(
      [["feeCapMillicents"]],
    );
    expect(MandateRequestSchema.safeParse({ ...x, scope: "linkedin_posts" }).success).toBe(false);
    expect(MandateRequestSchema.safeParse({ ...x, destinationId: "" }).success).toBe(false);
  });
});

describe("autopilot inputs", () => {
  it("allows one mandate per channel under the current consent text", () => {
    const allow = { botId: "bot-1", mandates: [x, articles], consentVersion: CONSENT_VERSION };
    expect(AllowAutopilotInput.parse(allow)).toEqual(allow);
    expect(
      AllowAutopilotInput.parse({ ...allow, mandates: [x], quietFrom: 1320, quietTo: 420 }),
    ).toEqual({ ...allow, mandates: [x], quietFrom: 1320, quietTo: 420 });
    expect(issuePaths(AllowAutopilotInput.safeParse({ ...allow, mandates: [x, x] }))).toEqual([
      ["mandates"],
    ]);
    expect(AllowAutopilotInput.safeParse({ ...allow, mandates: [] }).success).toBe(false);
    expect(AllowAutopilotInput.safeParse({ ...allow, mandates: [x, articles, x] }).success).toBe(
      false,
    );
    expect(issuePaths(AllowAutopilotInput.safeParse({ ...allow, consentVersion: 2 }))).toEqual([
      ["consentVersion"],
    ]);
    const { consentVersion: _version, ...unversioned } = allow;
    expect(AllowAutopilotInput.safeParse(unversioned).success).toBe(false);
    for (const quietFrom of [-1, 1440, 60.5]) {
      expect(AllowAutopilotInput.safeParse({ ...allow, quietFrom }).success).toBe(false);
    }
  });

  it("sets quiet hours or the AI line by version, never nothing", () => {
    expect(SetAutopilotInput.parse({ botId: "bot-1", version: 0, discloseAi: true })).toEqual({
      botId: "bot-1",
      version: 0,
      discloseAi: true,
    });
    expect(SetAutopilotInput.safeParse({ botId: "bot-1", version: 3, quietTo: 0 }).success).toBe(
      true,
    );
    expect(SetAutopilotInput.safeParse({ botId: "bot-1", version: 3 }).success).toBe(false);
    expect(
      SetAutopilotInput.safeParse({ botId: "bot-1", version: -1, discloseAi: true }).success,
    ).toBe(false);
  });

  it("resumes the bot or one channel, and turns one channel off", () => {
    expect(ResumeAutopilotInput.parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    expect(ResumeAutopilotInput.parse({ botId: "bot-1", scope: "x_posts" }).scope).toBe("x_posts");
    expect(TurnOffAutopilotInput.safeParse({ botId: "bot-1" }).success).toBe(false);
    expect(TurnOffAutopilotInput.parse({ botId: "bot-1", scope: "cms_publish" }).scope).toBe(
      "cms_publish",
    );
  });
});

describe("autopilot view", () => {
  it("carries scheduled preparation independently from publishing state", () => {
    const work = { enabledSchedules: 2, nextRunAt: "2026-10-13T09:00:00.000Z" };
    expect(AutopilotViewSchema.parse({ ...view, rows: [], work }).work).toEqual(work);
    expect(
      AutopilotViewSchema.safeParse({ ...view, work: { enabledSchedules: -1, nextRunAt: null } })
        .success,
    ).toBe(false);
    for (const setupPending of [true, false])
      expect(AutopilotViewSchema.parse({ ...view, work: { ...work, setupPending } }).work).toEqual({
        ...work,
        setupPending,
      });
    expect(
      AutopilotViewSchema.safeParse({ ...view, work: { ...work, setupPending: "yes" } }).success,
    ).toBe(false);
  });

  it("parses every row state", () => {
    expect(AUTOPILOT_ROW_STATES).toEqual(["off", "on", "paused", "reconnect", "ended"]);
    expect(AutopilotViewSchema.parse(view)).toEqual(view);
    for (const state of AUTOPILOT_ROW_STATES) {
      expect(AutopilotViewSchema.safeParse({ ...view, rows: [{ ...row, state }] }).success).toBe(
        true,
      );
    }
    const { mandate: _mandate, nextAt: _next, spentMillicents: _spent, ...off } = row;
    const offRow = { ...off, state: "off" as const, scope: "cms_publish" as const };
    expect(AutopilotViewSchema.parse({ ...view, rows: [row, offRow] }).rows).toHaveLength(2);
    expect(AutopilotViewSchema.safeParse({ ...view, rows: [row, offRow, row] }).success).toBe(
      false,
    );
    expect(
      AutopilotViewSchema.safeParse({ ...view, rows: [{ ...row, state: "gone" }] }).success,
    ).toBe(false);
    const paused = { ...view, settings: { ...view.settings, pausedAt: AT, version: 0 } };
    expect(AutopilotViewSchema.parse(paused)).toEqual(paused);
  });

  it("carries a stopped mandate, 100 destinations and the blocked runs, with no policy on the wire", () => {
    const stopped = {
      ...row,
      state: "ended" as const,
      mandate: { ...row.mandate, revokedAt: AT, pauseReason: "stops", cap: 9, holdMinutes: 2000 },
    };
    expect(AutopilotViewSchema.safeParse({ ...view, rows: [stopped] }).success).toBe(true);
    const destinations = Array.from({ length: 100 }, (_, index) => ({
      id: `conn-${index}:blog`,
      name: `Example Co blog ${index}`,
      connectedAt: AT,
    }));
    expect(
      AutopilotViewSchema.safeParse({ ...view, rows: [{ ...row, destinations }] }).success,
    ).toBe(true);
    expect(
      AutopilotViewSchema.safeParse({
        ...view,
        rows: [{ ...row, destinations: [...destinations, destinations[0]] }],
      }).success,
    ).toBe(false);
    const blocked = [
      { slot: "content", outcome: "needs_plan", at: AT },
      { slot: "communities", outcome: "human_check", at: AT },
      { slot: "social", outcome: "needs_owner", at: AT },
    ];
    expect(AutopilotViewSchema.parse({ ...view, blocked }).blocked).toEqual(blocked);
    expect(
      AutopilotViewSchema.safeParse({
        ...view,
        blocked: [{ slot: "social", outcome: "ran", at: AT }],
      }).success,
    ).toBe(false);
    expect(
      AutopilotViewSchema.safeParse({
        ...view,
        blocked: [...CMO_SLOT_IDS, "measure"].map((slot) => ({
          slot,
          outcome: "needs_plan",
          at: AT,
        })),
      }).success,
    ).toBe(false);
    for (const bad of [{ quietFrom: 1440 }, { timeZone: "" }, { version: -1 }]) {
      expect(
        AutopilotViewSchema.safeParse({ ...view, settings: { ...view.settings, ...bad } }).success,
      ).toBe(false);
    }
  });
});

describe("autopilot procedures", () => {
  it("reads and changes the view, with fixed error text", () => {
    const autopilot = appContract.autopilot;
    expect(inputOf(autopilot.get).parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    expect(inputOf(autopilot.pause).parse({ botId: "bot-1" })).toEqual({ botId: "bot-1" });
    for (const procedure of Object.values(autopilot)) {
      expect(outputOf(procedure).parse(view)).toEqual(view);
    }
    expect(autopilotErrors).toEqual({
      MANDATE_REFUSED: { status: 400, message: "That account can’t run on autopilot." },
      CONFLICT: { status: 409, message: "Changed" },
    });
    expect(Object.keys(errorsOf(autopilot.allow))).toEqual(["MANDATE_REFUSED", "CONFLICT"]);
    expect(Object.keys(errorsOf(autopilot.set))).toEqual(["MANDATE_REFUSED", "CONFLICT"]);
    expect(Object.keys(errorsOf(autopilot.get))).toEqual([]);
  });
});
