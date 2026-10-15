import { oc } from "@orpc/contract";
import * as z from "zod";
import { ChannelNonceInput } from "./channels.js";
import { Id, IsoDate } from "./domain.js";

export const GATHER_PARTICIPANT_LIMIT = 8;
export const GATHER_BOT_LIMIT = 2;
export const GATHER_HEARTBEAT_MS = 45_000;
export const GATHER_SIGNAL_LIMIT = 128;
export const GATHER_REPLY_LIMIT = 30;

export const GatherParticipantSchema = z.object({
  id: Id,
  memberId: Id,
  joinedAt: IsoDate,
  muted: z.boolean(),
});
export type GatherParticipant = z.infer<typeof GatherParticipantSchema>;

/** Transport descriptions are transient: never persist, log, or include them in errors. */
export const GatherSignalDataSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offer"), sdp: z.string().min(1).max(32_768) }),
  z.object({ kind: z.literal("answer"), sdp: z.string().min(1).max(32_768) }),
  z.object({
    kind: z.literal("ice"),
    candidate: z.string().max(4_096),
    sdpMid: z.string().max(128).nullable(),
    sdpMLineIndex: z.number().int().min(0).max(128).nullable(),
  }),
]);
export type GatherSignalData = z.infer<typeof GatherSignalDataSchema>;
export const GatherSignalSchema = z.object({
  seq: z.number().int().positive(),
  fromParticipantId: Id,
  signal: GatherSignalDataSchema,
});
export type GatherSignal = z.infer<typeof GatherSignalSchema>;

export const GatherRoomSchema = z.object({
  id: Id,
  channelId: Id,
  participants: z.array(GatherParticipantSchema).max(GATHER_PARTICIPANT_LIMIT),
  bots: z
    .array(
      z.object({
        botId: Id,
        question: z.string().max(10_000).optional(),
        name: z.string(),
        askedByMemberId: Id,
        status: z.enum(["idle", "running", "failed"]),
      }),
    )
    .max(GATHER_BOT_LIMIT),
  replies: z
    .array(
      z.object({
        id: Id,
        question: z.string().max(10_000).optional(),
        botId: Id,
        text: z.string().max(10_000),
        createdAt: IsoDate,
      }),
    )
    .max(GATHER_REPLY_LIMIT),
});
export type GatherRoom = z.infer<typeof GatherRoomSchema>;

export const GatherTargetInput = z.object({ channelId: Id, roomId: Id, participantId: Id });
export const GatherJoinInput = z.object({ channelId: Id, clientNonce: ChannelNonceInput });
export const GatherPollInput = GatherTargetInput.extend({
  after: z.number().int().nonnegative().default(0),
  muted: z.boolean().optional(),
});
export const GatherSendSignalInput = GatherTargetInput.extend({
  toParticipantId: Id,
  signal: GatherSignalDataSchema,
});
export const GatherAskInput = GatherTargetInput.extend({
  botId: Id,
  text: z.string().trim().min(1).max(10_000),
  clientNonce: ChannelNonceInput,
});

const errors = {
  NOT_FOUND: { status: 404, message: "Gather unavailable" },
  BAD_REQUEST: { status: 400, message: "Invalid Gather request" },
  CONFLICT: { status: 409, message: "Gather is busy. Try again." },
  FORBIDDEN: { status: 403, message: "Only the bot’s owner can invite it." },
  PRECONDITION_FAILED: { status: 412, message: "The bot is unavailable." },
};
export const GatherIceServerSchema = z.object({
  urls: z.array(z.string().max(2_048)).max(4),
  username: z.string().max(256).optional(),
  credential: z.string().max(256).optional(),
});
export type GatherIceServer = z.infer<typeof GatherIceServerSchema>;
const iceServers = z.array(GatherIceServerSchema).max(4).default([]);
const ok = z.object({ ok: z.literal(true) });
export const gatherContract = {
  status: oc
    .errors(errors)
    .input(z.object({ channelId: Id }))
    .output(z.object({ room: GatherRoomSchema.nullable() })),
  join: oc
    .errors(errors)
    .input(GatherJoinInput)
    .output(z.object({ room: GatherRoomSchema, participantId: Id, iceServers })),
  poll: oc
    .errors(errors)
    .input(GatherPollInput)
    .output(
      z.object({
        room: GatherRoomSchema,
        signals: z.array(GatherSignalSchema),
        cursor: z.number().int().nonnegative(),
        iceServers,
      }),
    ),
  signal: oc.errors(errors).input(GatherSendSignalInput).output(ok),
  leave: oc.errors(errors).input(GatherTargetInput).output(ok),
  /** The owner explicitly shares this new answer with this room; private chat history stays private. */
  ask: oc
    .errors(errors)
    .input(GatherAskInput)
    .output(z.object({ room: GatherRoomSchema })),
};
