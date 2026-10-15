import { oc } from "@orpc/contract";
import * as z from "zod";
import { BotSchema, Id, IsoDate } from "./domain.js";
import { TeamMemberSchema, TeamSummarySchema } from "./teams.js";

export const CHANNEL_NAME_MAX_LENGTH = 80;
export const CHANNEL_MESSAGE_MAX_LENGTH = 10_000;
export const CHANNEL_MESSAGES_PAGE_SIZE = 200;

/** Channel names and messages are user content and must never be logged. */
export const ChannelNameInput = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(CHANNEL_NAME_MAX_LENGTH)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const ChannelTextInput = z.string().trim().min(1).max(CHANNEL_MESSAGE_MAX_LENGTH);
export const ChannelNonceInput = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const ChannelVisibilitySchema = z.enum(["public", "private"]);
export type ChannelVisibility = z.infer<typeof ChannelVisibilitySchema>;

/** A workspace channel; account identifiers and membership grants never go on the wire. */
export const ChannelSchema = z.object({
  id: Id,
  teamId: Id,
  name: ChannelNameInput,
  visibility: ChannelVisibilitySchema,
  createdAt: IsoDate,
});
export type Channel = z.infer<typeof ChannelSchema>;

export const ChannelMessageSchema = z.object({
  id: Id,
  channelId: Id,
  seq: z.number().int().positive(),
  /** Team-scoped opaque membership id, never the account id. */
  authorMemberId: Id,
  text: ChannelTextInput,
  createdAt: IsoDate,
});
export type ChannelMessage = z.infer<typeof ChannelMessageSchema>;

export const CreateChannelInput = z.object({
  teamId: Id,
  name: ChannelNameInput,
  visibility: ChannelVisibilitySchema,
  memberIds: z.array(Id).max(100).default([]),
  botIds: z.array(Id).max(100).default([]),
});
export const SendChannelMessageInput = z.object({
  channelId: Id,
  text: ChannelTextInput,
  clientNonce: ChannelNonceInput,
});

const target = z.object({ channelId: Id });
const channelErrors = {
  NOT_FOUND: { status: 404, message: "Channel unavailable" },
  BAD_REQUEST: { status: 400, message: "Invalid channel request" },
  CONFLICT: { status: 409, message: "Channel request conflicts with existing content" },
};

export const channelsContract = {
  /** Omitted teamId selects the owned team. Candidates confer no bot chat or computer access. */
  list: oc
    .errors(channelErrors)
    .input(z.object({ teamId: Id.optional() }))
    .output(
      z.object({
        team: TeamSummarySchema.nullable(),
        channels: z.array(ChannelSchema),
        members: z.array(TeamMemberSchema),
        bots: z.array(BotSchema),
      }),
    ),
  create: oc
    .errors(channelErrors)
    .input(CreateChannelInput)
    .output(z.object({ channel: ChannelSchema })),
  get: oc
    .errors(channelErrors)
    .input(target)
    .output(
      z.object({
        channel: ChannelSchema,
        members: z.array(TeamMemberSchema),
        bots: z.array(BotSchema),
      }),
    ),
  /** Ascending sequence, at most CHANNEL_MESSAGES_PAGE_SIZE rows after the cursor. */
  messages: oc
    .errors(channelErrors)
    .input(target.extend({ after: z.number().int().nonnegative().optional() }))
    .output(z.object({ messages: z.array(ChannelMessageSchema) })),
  send: oc
    .errors(channelErrors)
    .input(SendChannelMessageInput)
    .output(z.object({ message: ChannelMessageSchema })),
};
