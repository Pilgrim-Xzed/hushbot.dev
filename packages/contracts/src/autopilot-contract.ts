import { oc } from "@orpc/contract";
import * as z from "zod";
import type { AutopilotScopeRule } from "./autopilot.js";
import {
  AUTOPILOT_SCOPES,
  AutopilotScopeSchema,
  CONSENT_VERSION,
  SCOPE_RULES,
} from "./autopilot.js";
import { CMO_SLOT_IDS } from "./cmo-slots.js";
import { StandingGrantSchema } from "./connections.js";
import { Id, IsoDate } from "./domain.js";
import { DestinationIdSchema } from "./marketing-items.js";

/**
 * The Autopilot card's one read and the owner's Allow, Change, Pause, Resume
 * and Turn off. Output schemas carry storage bounds only; the policy limits
 * are on the inputs and in core.
 */
const count = z.number().int().min(0);
const minuteOfDay = z.number().int().min(0).max(1439);

/** The bot's own autopilot settings; defaults (version 0) before the row exists. */
export const AutopilotSettingsSchema = z.object({
  /** Publishing-only pause. */
  pausedAt: IsoDate.optional(),
  /** Stops recurring CMO runs and background work independently of publishing pause. */
  workPausedAt: IsoDate.optional(),
  /** Quiet hours as minutes of the slots' local day; equal means none. */
  quietFrom: minuteOfDay,
  quietTo: minuteOfDay,
  /** The slots' zone: where quiet hours and daily caps are counted. Never logged. */
  timeZone: z.string().min(1).max(64),
  /** Live articles end with AI_DISCLOSURE_LINE. */
  discloseAi: z.boolean(),
  /** CAS version for `set`; 0 before the row exists. */
  version: z.number().int().min(0),
});
export type AutopilotSettings = z.infer<typeof AutopilotSettingsSchema>;

export const AUTOPILOT_ROW_STATES = ["off", "on", "paused", "reconnect", "ended"] as const;
export const AutopilotRowStateSchema = z.enum(AUTOPILOT_ROW_STATES);
export type AutopilotRowState = z.infer<typeof AutopilotRowStateSchema>;

/** A connected destination the scope can use; `name` is the provider's name for the owner's property. */
export const AutopilotDestinationSchema = z.object({
  id: DestinationIdSchema,
  name: z.string().trim().min(1).max(120),
  /** When its connection was made, for the sheet's picker. */
  connectedAt: IsoDate,
});
export type AutopilotDestination = z.infer<typeof AutopilotDestinationSchema>;

/** One channel's row on the card. */
export const AutopilotRowSchema = z.object({
  scope: AutopilotScopeSchema,
  state: AutopilotRowStateSchema,
  /** Destinations that can carry the scope (for cms: that can unpublish); at most 100. */
  destinations: z.array(AutopilotDestinationSchema).max(100),
  /** Connected cms destinations that can't unpublish, so can't carry live articles. */
  otherDestinations: count,
  /** The live mandate, or the newest one that ended or was stopped in the last 7 days. */
  mandate: StandingGrantSchema.optional(),
  /** Sent today on the slots' local day, queued in Going out, and the next send. */
  sentToday: count,
  queued: count,
  nextAt: IsoDate.optional(),
  /** X fees counted against the limit over the last 30 days, in millicents; x_posts only. */
  spentMillicents: count.optional(),
  sent30d: count,
  removed30d: count,
  /** The owner has not yet published on this channel, so the first post waits for their tap. */
  firstPostNeeded: z.boolean(),
  /** Unedited owner approvals in a row on the channel, for the earned offer. */
  streak: count,
});
export type AutopilotRow = z.infer<typeof AutopilotRowSchema>;

/** A slot run in the last 24 hours that stopped short and needs the owner. */
export const AutopilotBlockedSchema = z.object({
  slot: z.enum(CMO_SLOT_IDS),
  outcome: z.enum(["human_check", "needs_owner", "needs_plan", "waiting_app"]),
  at: IsoDate,
});
export type AutopilotBlocked = z.infer<typeof AutopilotBlockedSchema>;

export const AutopilotViewSchema = z.object({
  settings: AutopilotSettingsSchema,
  rows: z.array(AutopilotRowSchema).max(AUTOPILOT_SCOPES.length),
  blocked: z.array(AutopilotBlockedSchema).max(CMO_SLOT_IDS.length),
  /** Internal recurring work, independent of permission to publish externally. */
  work: z
    .object({
      enabledSchedules: count,
      nextRunAt: IsoDate.nullable(),
      /** Initial setup is incomplete; independent of whether the owner disabled its schedules. */
      setupPending: z.boolean().optional(),
    })
    .optional(),
});
export type AutopilotView = z.infer<typeof AutopilotViewSchema>;

/** One channel the owner allows, within its scope's rules. */
export const MandateRequestSchema = z
  .object({
    scope: AutopilotScopeSchema,
    destinationId: DestinationIdSchema,
    cap: z.number().int().min(1),
    holdMinutes: z.number().int(),
    feeCapMillicents: z.number().int().optional(),
  })
  .superRefine((request, ctx) => {
    const rule: AutopilotScopeRule = SCOPE_RULES[request.scope];
    if (request.cap > rule.capMax) {
      ctx.addIssue({ code: "custom", path: ["cap"], message: `At most ${rule.capMax} a day` });
    }
    if (!rule.holdChoices.includes(request.holdMinutes)) {
      ctx.addIssue({ code: "custom", path: ["holdMinutes"], message: "Not one of the waits" });
    }
    const fees = rule.feeCapChoices;
    const fee = request.feeCapMillicents;
    if (fees ? fee === undefined || !fees.includes(fee) : fee !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["feeCapMillicents"],
        message: fees ? "Not one of the fee limits" : "No fee limit here",
      });
    }
  });
export type MandateRequest = z.input<typeof MandateRequestSchema>;

/** Allow (also Change and Renew): one new 30-day mandate per channel, under the current consent text. */
export const AllowAutopilotInput = z.object({
  botId: Id,
  mandates: z
    .array(MandateRequestSchema)
    .min(1)
    .max(AUTOPILOT_SCOPES.length)
    .refine(
      (mandates) => new Set(mandates.map((mandate) => mandate.scope)).size === mandates.length,
      "One mandate per channel",
    ),
  consentVersion: z.literal(CONSENT_VERSION),
  quietFrom: minuteOfDay.optional(),
  quietTo: minuteOfDay.optional(),
});
export type AllowAutopilotInput = z.input<typeof AllowAutopilotInput>;

/** Quiet hours or the AI line, by the settings' version; CONFLICT when it is stale. */
export const SetAutopilotInput = z
  .object({
    botId: Id,
    version: z.number().int().min(0),
    quietFrom: minuteOfDay.optional(),
    quietTo: minuteOfDay.optional(),
    discloseAi: z.boolean().optional(),
  })
  .refine(
    (input) =>
      input.quietFrom !== undefined ||
      input.quietTo !== undefined ||
      input.discloseAi !== undefined,
    "Nothing to change",
  );
export type SetAutopilotInput = z.input<typeof SetAutopilotInput>;

/** Publishing only by default; all recurring work when explicitly requested. */
export const PauseAutopilotInput = z.object({ botId: Id, work: z.literal("all").optional() });
export type PauseAutopilotInput = z.input<typeof PauseAutopilotInput>;

/** Resume recurring work, publishing, or one channel a breaker paused. */
export const ResumeAutopilotInput = z
  .object({
    botId: Id,
    scope: AutopilotScopeSchema.optional(),
    work: z.literal("all").optional(),
  })
  .refine((input) => !(input.scope && input.work), "Choose work or a channel");
export type ResumeAutopilotInput = z.input<typeof ResumeAutopilotInput>;

/** Ends one channel's mandate; its queued items go back to Needs you. */
export const TurnOffAutopilotInput = z.object({ botId: Id, scope: AutopilotScopeSchema });
export type TurnOffAutopilotInput = z.input<typeof TurnOffAutopilotInput>;

/** Fixed text only: never a provider's words, a body or a URL. */
export const autopilotErrors = {
  MANDATE_REFUSED: { status: 400, message: "That account can’t run on autopilot." },
  CONFLICT: { status: 409, message: "Changed" },
};

/** Owner-scoped; never gated: autopilot spends no compute of its own. Each call returns the fresh view. */
export const autopilotContract = {
  get: oc.input(z.object({ botId: Id })).output(AutopilotViewSchema),
  allow: oc.errors(autopilotErrors).input(AllowAutopilotInput).output(AutopilotViewSchema),
  set: oc.errors(autopilotErrors).input(SetAutopilotInput).output(AutopilotViewSchema),
  pause: oc.input(PauseAutopilotInput).output(AutopilotViewSchema),
  resume: oc.input(ResumeAutopilotInput).output(AutopilotViewSchema),
  turnOff: oc.input(TurnOffAutopilotInput).output(AutopilotViewSchema),
};
