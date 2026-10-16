import * as z from "zod";
import { BOT_TEMPLATE_IDS } from "./bot-templates.js";
import { PLAN_IDS, PLAN_TERMS } from "./plans.js";

export const Id = z.string().min(1);
export const IsoDate = z.string().datetime({ offset: true });

export const BOT_NAME_MAX_LENGTH = 64;
export const BOT_DESCRIPTION_MAX_LENGTH = 280;
export const BOT_TASK_MAX_LENGTH = 4000;
export const BOT_SESSION_LIMIT = 20;
export const DEFAULT_TASK_SESSION_NAME = "Sub task";
export const BOT_CHARACTERS = ["hush", "lens", "scout", "patch"] as const;

export const BotCharacterSchema = z.enum(BOT_CHARACTERS);
export type BotCharacter = z.infer<typeof BotCharacterSchema>;
export const BotDescriptionSchema = z.string().trim().max(BOT_DESCRIPTION_MAX_LENGTH);
export const BotTemplateIdSchema = z.enum(BOT_TEMPLATE_IDS);
export const BotTemplateSetupSchema = z.enum(["pending", "ready"]);
export type BotTemplateSetup = z.infer<typeof BotTemplateSetupSchema>;

export const DEFAULT_BOT_CHARACTER: BotCharacter = "hush";

/**
 * Canonical display form of an account number: six dash-joined groups of four
 * Crockford base32 characters (no I, L, O, U).
 */
export const ACCOUNT_NUMBER_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){5}$/;

export const AccountNumberSchema = z.string().regex(ACCOUNT_NUMBER_PATTERN);
export type AccountNumber = z.infer<typeof AccountNumberSchema>;

/** Raw login input; normalization (case, O/I/L mapping, separators) happens server-side. */
export const AccountNumberInput = z.string().trim().min(1).max(64);

/** Wire bot — never carries userId. */
export const BotSchema = z.object({
  id: Id,
  name: z.string().min(1).max(BOT_NAME_MAX_LENGTH),
  description: BotDescriptionSchema,
  character: BotCharacterSchema,
  templateId: BotTemplateIdSchema.optional(),
  /** Dedicated product workspace, reserved before setup. Opaque, never a URL. */
  templateSpaceId: Id.optional(),
  templateSetup: BotTemplateSetupSchema.optional(),
  /**
   * Deprecated and always "cloud", the one type every plan in their bundled
   * catalog lists: desktop renderers from before every bot was Confidential lock
   * any bot without it. Nothing current reads it; remove once they have updated.
   */
  computerType: z.literal("cloud").optional(),
  /** Task sessions retain separate conversations and runs beneath their parent bot. */
  parentBotId: Id.optional(),
  /** A reply thread keeps its source as opaque ids, without copying message content. */
  threadSourceBotId: Id.optional(),
  threadSourceMessageId: Id.optional(),
  task: z.string().trim().min(1).max(BOT_TASK_MAX_LENGTH).optional(),
  /** Set while a task session is shelved: read-only until restored; its history and id stay. */
  archivedAt: IsoDate.optional(),
  createdAt: IsoDate,
  /** Set by the server only for the account's canonical workspace assistant. */
  isWorkspaceAssistant: z.boolean().optional(),
});
export type Bot = z.infer<typeof BotSchema>;

export const TEAM_NAME_MAX_LENGTH = 48;
/** Raw team-name input; trimmed. Team names are user content: never logged. */
export const TeamNameInput = z.string().trim().min(1).max(TEAM_NAME_MAX_LENGTH);

/** Wire team — never carries ownerId. */
export const TeamSchema = z.object({
  id: Id,
  name: z.string().min(1).max(TEAM_NAME_MAX_LENGTH),
  createdAt: IsoDate,
});
export type Team = z.infer<typeof TeamSchema>;

export const PlanIdSchema = z.enum(PLAN_IDS);
export const PlanTermSchema = z.enum(PLAN_TERMS);

export const SUBSCRIPTION_STATUSES = ["active", "expired"] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

/** A team's plan. `status` is computed at read time from `currentPeriodEnd`. */
export const SubscriptionSchema = z.object({
  planId: PlanIdSchema,
  term: PlanTermSchema,
  status: SubscriptionStatusSchema,
  currentPeriodEnd: IsoDate,
});
export type Subscription = z.infer<typeof SubscriptionSchema>;

export const SUBSCRIPTION_REQUIRED_REASONS = [
  "no_team",
  "no_subscription",
  "expired",
  "bot_limit",
] as const;
export const SubscriptionRequiredReasonSchema = z.enum(SUBSCRIPTION_REQUIRED_REASONS);
export type SubscriptionRequiredReason = z.infer<typeof SubscriptionRequiredReasonSchema>;

export const MeSchema = z.object({
  userId: Id,
  createdAt: IsoDate,
  /** Whether the account number has been confirmed as saved (or proven by a login). */
  backupConfirmed: z.boolean(),
  team: TeamSchema.nullable(),
  subscription: SubscriptionSchema.nullable(),
});
export type Me = z.infer<typeof MeSchema>;

export const CreateBotInput = z.object({
  name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH),
  description: BotDescriptionSchema.default(""),
  character: BotCharacterSchema.default(DEFAULT_BOT_CHARACTER),
  templateId: BotTemplateIdSchema.optional(),
  /** Retry key scoped to the owner. Not a credential and never logged. */
  clientNonce: z.string().min(1).max(64).optional(),
  /**
   * Store the bot's introduction as its first message, so its new chat opens
   * on a greeting and a question.
   */
  introduce: z.boolean().optional(),
});
export type CreateBotInput = z.input<typeof CreateBotInput>;

export const RenameBotInput = z.object({
  botId: Id,
  name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH),
});
export type RenameBotInput = z.input<typeof RenameBotInput>;

export const CreateBotSessionInput = z
  .object({
    botId: Id,
    /** Open the one follow-up thread for this settled bot reply in botId's conversation. */
    sourceMessageId: Id.optional(),
    name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH).default(DEFAULT_TASK_SESSION_NAME),
    task: z.string().trim().min(1).max(BOT_TASK_MAX_LENGTH).optional(),
    /** Retry key for opening a blank conversation, never persisted as a credential. */
    clientNonce: z.string().min(1).max(64).optional(),
  })
  .refine(
    (input) =>
      !input.sourceMessageId ||
      (!input.clientNonce && !input.task && input.name === DEFAULT_TASK_SESSION_NAME),
    { message: "Reply threads use their source message as the creation key" },
  )
  .refine(
    (input) => !input.clientNonce || (!input.task && input.name === DEFAULT_TASK_SESSION_NAME),
    {
      message: "Creation retry keys are only supported for blank sub tasks",
    },
  );
export type CreateBotSessionInput = z.input<typeof CreateBotSessionInput>;
