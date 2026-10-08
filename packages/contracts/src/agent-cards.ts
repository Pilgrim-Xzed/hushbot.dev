import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./domain.js";

export const AgentCardTypeSchema = z.enum(["single_use", "multi_use"]);
export type AgentCardType = z.infer<typeof AgentCardTypeSchema>;
export const AgentCardStatusSchema = z.enum([
  "open",
  "in_use",
  "paused",
  "pausing",
  "closing",
  "closed",
  "approval_pending",
  "unknown",
]);
export const AgentCardSchema = z.object({
  id: Id,
  last4: z.string().regex(/^\d{4}$/),
  expiry: z.string().nullable(),
  limitCents: z.number().int().nonnegative(),
  balanceCents: z.number().int().nonnegative(),
  status: AgentCardStatusSchema,
  type: AgentCardTypeSchema.nullable(),
  assignedBotIds: z.array(Id),
  testMode: z.boolean(),
});
export type AgentCard = z.infer<typeof AgentCardSchema>;
export const AgentCardsStatusSchema = z.object({
  available: z.boolean(),
  mode: z.enum(["sandbox", "production"]).nullable(),
  setupConfigured: z.boolean(),
  connected: z.boolean(),
  onboardingStatus: z.enum(["pending", "verified", "completed", "expired"]).nullable(),
});
export type AgentCardsStatus = z.infer<typeof AgentCardsStatusSchema>;
export const AgentCardGateSchema = z.enum([
  "kyc_required",
  "insufficient_balance",
  "deposit_confirming",
  "payment_method_required",
  "org_funding_required",
  "funding_in_progress",
  "approval_required",
  "unavailable",
]);
export type AgentCardGate = z.infer<typeof AgentCardGateSchema>;
export const AgentCardBotIdsInput = z
  .array(Id)
  .max(100)
  .transform((ids) => [...new Set(ids)].sort());
export const AssignAgentCardInput = z.object({ cardId: Id, botIds: AgentCardBotIdsInput });
export const CreateAgentCardInput = z.object({
  botIds: AgentCardBotIdsInput,
  amountCents: z.number().int().min(100).max(2_000_000),
  type: AgentCardTypeSchema,
  clientNonce: z.string().min(1).max(64),
});
export const CreateAgentCardResultSchema = z.object({
  card: AgentCardSchema.nullable(),
  gate: AgentCardGateSchema.nullable(),
  actionUrl: z.url().nullable(),
  retryAfterSeconds: z.number().int().positive().nullable(),
});
export type CreateAgentCardResult = z.infer<typeof CreateAgentCardResultSchema>;

const errors = {
  UNAUTHORIZED: { status: 401 },
  NOT_FOUND: { status: 404 },
  CONFLICT: { status: 409 },
  PRECONDITION_FAILED: { status: 412 },
  SANDBOX_VERIFICATION_PENDING: { status: 412 },
  SANDBOX_PAYMENT_PENDING: { status: 412 },
  SERVICE_UNAVAILABLE: { status: 503 },
} as const;

export const agentCardsContract = {
  status: oc.errors(errors).output(AgentCardsStatusSchema),
  ensureSandbox: oc
    .route({ method: "POST" })
    .errors(errors)
    .output(z.object({ card: AgentCardSchema })),
  setup: oc
    .route({ method: "POST" })
    .errors(errors)
    .output(z.object({ url: z.url() })),
  refreshSetup: oc.route({ method: "POST" }).errors(errors).output(AgentCardsStatusSchema),
  continueSetup: oc
    .errors(errors)
    .input(z.object({ step: z.enum(["verification", "funding"]) }))
    .output(z.object({ url: z.url().nullable(), complete: z.boolean() })),
  list: oc.errors(errors).output(z.object({ cards: z.array(AgentCardSchema) })),
  create: oc.errors(errors).input(CreateAgentCardInput).output(CreateAgentCardResultSchema),
  assign: oc
    .errors(errors)
    .input(AssignAgentCardInput)
    .output(z.object({ ok: z.literal(true) })),
};
