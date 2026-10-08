import { oc } from "@orpc/contract";
import * as z from "zod";
import { IsoDate } from "./domain.js";

/** Provider data is returned on demand, never persisted in Hush. */
export const AgentMailboxSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  address: z.string().min(1).max(320),
});
export type AgentMailbox = z.infer<typeof AgentMailboxSchema>;
export const AvailableAgentMailboxSchema = AgentMailboxSchema.extend({
  active: z.boolean(),
});
export type AvailableAgentMailbox = z.infer<typeof AvailableAgentMailboxSchema>;
export const AgentMailThreadSchema = z.object({
  id: z.string().min(1).max(1000),
  subject: z.string().max(2000),
  preview: z.string().max(4000),
  participants: z.array(z.string().max(1000)).max(100),
  updatedAt: IsoDate,
  unread: z.boolean().optional(),
});
export const AgentMailMessageSchema = z.object({
  id: z.string().min(1).max(1000),
  from: z.string().max(1000),
  to: z.array(z.string().max(1000)).max(100),
  text: z.string().max(200000),
  createdAt: IsoDate,
});
export const AgentMailThreadsSchema = z.object({
  threads: z.array(AgentMailThreadSchema).max(100),
  nextCursor: z.string().max(4000).optional(),
});
export type AgentMailThreads = z.infer<typeof AgentMailThreadsSchema>;
export const AgentMailThreadMessagesSchema = z.object({
  messages: z.array(AgentMailMessageSchema).max(100),
  nextCursor: z.string().max(4000).optional(),
});
export type AgentMailThreadMessages = z.infer<typeof AgentMailThreadMessagesSchema>;

const errors = {
  UNAUTHORIZED: { status: 401, message: "Sign in required" },
  NOT_FOUND: { status: 404, message: "Mailbox not found" },
  PRECONDITION_FAILED: { status: 412, message: "Mail is not available" },
  BAD_GATEWAY: { status: 502, message: "Mail service unavailable" },
};
const page = z.object({ cursor: z.string().min(1).max(4000).optional() });
export const agentMailContract = {
  get: oc
    .errors(errors)
    .output(z.object({ available: z.boolean(), mailbox: AgentMailboxSchema.nullable() })),
  availableInboxes: oc
    .errors(errors)
    .output(z.object({ inboxes: z.array(AvailableAgentMailboxSchema) })),
  create: oc
    .route({ method: "POST" })
    .errors(errors)
    .output(z.object({ mailbox: AgentMailboxSchema })),
  assign: oc
    .errors(errors)
    .input(z.object({ inboxId: AgentMailboxSchema.shape.id }))
    .output(z.object({ mailbox: AgentMailboxSchema })),
  threads: oc.errors(errors).input(page).output(AgentMailThreadsSchema),
  thread: oc
    .errors(errors)
    .input(page.extend({ threadId: z.string().min(1).max(1000) }))
    .output(AgentMailThreadMessagesSchema),
};
