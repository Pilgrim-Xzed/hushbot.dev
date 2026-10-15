import { createHash, randomUUID } from "node:crypto";
import type { GatherRoom, GatherSignal, GatherSignalData } from "@hush/contracts";
import {
  GATHER_BOT_LIMIT,
  GATHER_HEARTBEAT_MS,
  GATHER_PARTICIPANT_LIMIT,
  GATHER_REPLY_LIMIT,
  GATHER_SIGNAL_LIMIT,
  GatherAskInput,
  GatherJoinInput,
  GatherPollInput,
  GatherSendSignalInput,
} from "@hush/contracts";
import { ChannelNotFoundError, getChannel } from "./channels.js";
import type { ChatDeps } from "./chat.js";
import { sendMessage } from "./chat.js";
import type { RunExecutor } from "./executor.js";
import { GATHER_TASK, gatherSessionNonce } from "./gather-identity.js";
import { createBotLocks } from "./locks.js";
import type { Repos } from "./repos.js";
import { createBotSession } from "./services.js";

export class GatherError extends Error {
  constructor(
    public readonly code: "not_found" | "invalid" | "busy" | "forbidden" | "unavailable",
  ) {
    super("Gather unavailable");
    this.name = "GatherError";
  }
}

type Target = { userId: string; channelId: string; roomId: string; participantId: string };
type Peer = GatherRoom["participants"][number] & {
  userId: string;
  nonce: string;
  seenAt: number;
  signals: (GatherSignal & { expiresAt: number })[];
  cursor: number;
};
type RoomBot = GatherRoom["bots"][number] & {
  ownerId: string;
  sessionId: string;
  runId?: string;
  requests: Map<string, { textHash: string; runId: string }>;
};
type Room = {
  id: string;
  channelId: string;
  peers: Map<string, Peer>;
  bots: Map<string, RoomBot>;
  replies: GatherRoom["replies"];
  timer?: ReturnType<typeof setTimeout>;
};

/** One API process owns its live rooms. Audio never reaches this service. Restart ends every room. */
export function createGatherRooms(deps: {
  repos: Repos;
  now: () => Date;
  chat?: ChatDeps;
  executor?: Pick<RunExecutor, "start">;
}) {
  const rooms = new Map<string, Room>();
  const locks = createBotLocks();
  const remove = (room: Room) => {
    clearTimeout(room.timer);
    if (rooms.get(room.channelId) === room) rooms.delete(room.channelId);
  };
  const pruneExpired = (room: Room) => {
    const at = deps.now().getTime();
    for (const peer of room.peers.values()) {
      if (at - peer.seenAt >= GATHER_HEARTBEAT_MS) room.peers.delete(peer.id);
      else
        peer.signals = peer.signals.filter(
          (signal) => signal.expiresAt > at && room.peers.has(signal.fromParticipantId),
        );
    }
    if (!room.peers.size) remove(room);
  };
  const schedule = (room: Room) => {
    clearTimeout(room.timer);
    if (!room.peers.size) return;
    const next =
      Math.min(...Array.from(room.peers.values(), (peer) => peer.seenAt)) + GATHER_HEARTBEAT_MS;
    room.timer = setTimeout(
      () => {
        pruneExpired(room);
        if (room.peers.size) schedule(room);
      },
      Math.max(1_000, next - deps.now().getTime()),
    );
    room.timer.unref?.();
  };
  const wire = (room: Room): GatherRoom => ({
    id: room.id,
    channelId: room.channelId,
    participants: Array.from(room.peers.values(), ({ id, memberId, joinedAt, muted }) => ({
      id,
      memberId,
      joinedAt,
      muted,
    })),
    bots: Array.from(room.bots.values(), ({ botId, name, askedByMemberId, status, question }) => ({
      botId,
      name,
      askedByMemberId,
      status,
      ...(question ? { question } : {}),
    })),
    replies: room.replies.map((reply) => ({ ...reply })),
  });
  async function access(userId: string, channelId: string) {
    try {
      const detail = await getChannel(deps, { userId, channelId });
      const memberId = detail.members.find((member) => member.isYou)?.id;
      if (!memberId) throw new GatherError("not_found");
      return { ...detail, memberId };
    } catch (error) {
      if (error instanceof ChannelNotFoundError) throw new GatherError("not_found");
      throw error;
    }
  }
  async function current(userId: string, channelId: string) {
    const detail = await access(userId, channelId);
    const room = rooms.get(channelId);
    if (room) {
      pruneExpired(room);
      for (const peer of room.peers.values()) {
        try {
          const fresh = await access(peer.userId, channelId);
          if (fresh.memberId !== peer.memberId) room.peers.delete(peer.id);
        } catch (error) {
          if (!(error instanceof GatherError)) throw error;
          room.peers.delete(peer.id);
        }
      }
      for (const bot of room.bots.values()) {
        if (
          !detail.bots.some((selected) => selected.id === bot.botId) ||
          !Array.from(room.peers.values()).some(
            (peer) => peer.userId === bot.ownerId && peer.memberId === bot.askedByMemberId,
          )
        )
          room.bots.delete(bot.botId);
      }
      for (const peer of room.peers.values())
        peer.signals = peer.signals.filter((signal) => room.peers.has(signal.fromParticipantId));
      if (!room.peers.size) remove(room);
    }
    // Revalidate after inspecting other participants: leaving and rejoining cannot revive an old handle.
    const fresh = await access(userId, channelId);
    if (fresh.memberId !== detail.memberId) throw new GatherError("not_found");
    return { detail: fresh, room: rooms.get(channelId) };
  }
  async function participant(input: Target) {
    const { detail, room } = await current(input.userId, input.channelId);
    const peer = room?.peers.get(input.participantId);
    if (
      !room ||
      room.id !== input.roomId ||
      !peer ||
      peer.userId !== input.userId ||
      peer.memberId !== detail.memberId
    )
      throw new GatherError("not_found");
    return { room, peer, detail };
  }
  async function completed(room: Room) {
    for (const bot of room.bots.values()) {
      if (!bot.runId || bot.status !== "running") continue;
      const run = await deps.repos.runs.findById(bot.runId);
      if (!run || run.status === "queued" || run.status === "running") continue;
      bot.status = run.status === "done" ? "idle" : "failed";
      if (run.status !== "done") continue;
      const reply = (await deps.repos.messages.listByBot(bot.sessionId)).findLast(
        (message) => message.runId === run.id && message.role === "bot",
      );
      if (!reply || room.replies.some((item) => item.id === reply.id)) continue;
      // Conservative boundary: no tool arguments, output, or earlier working narration is shared.
      const boundary = reply.blocks.findLastIndex((block) => block.kind === "tool");
      const text = reply.blocks
        .flatMap((block, index) => (block.kind === "text" && index > boundary ? [block.text] : []))
        .join("\n\n")
        .trim()
        .slice(0, 10_000);
      if (text)
        room.replies = [
          ...room.replies,
          {
            id: reply.id,
            botId: bot.botId,
            ...(bot.question ? { question: bot.question } : {}),
            text,
            createdAt: reply.createdAt.toISOString(),
          },
        ].slice(-GATHER_REPLY_LIMIT);
    }
  }
  return {
    async status(input: { userId: string; channelId: string }) {
      return locks.withLock(input.channelId, async () => {
        const { room } = await current(input.userId, input.channelId);
        if (!room) return { room: null };
        const snapshot = wire(room);
        return {
          room: {
            ...snapshot,
            replies: [],
            bots: snapshot.bots.map(({ botId, name, askedByMemberId, status }) => ({
              botId,
              name,
              askedByMemberId,
              status,
            })),
          },
        };
      });
    },
    async join(input: { userId: string; channelId: string; clientNonce: string }) {
      if (!GatherJoinInput.safeParse(input).success) throw new GatherError("invalid");
      return locks.withLock(input.channelId, async () => {
        const { detail, room: existing } = await current(input.userId, input.channelId);
        const room: Room = existing ?? {
          id: randomUUID(),
          channelId: input.channelId,
          peers: new Map(),
          bots: new Map(),
          replies: [],
        };
        const retry = Array.from(room.peers.values()).find(
          (peer) =>
            peer.userId === input.userId &&
            peer.memberId === detail.memberId &&
            peer.nonce === input.clientNonce,
        );
        if (retry) {
          retry.seenAt = deps.now().getTime();
          schedule(room);
          return { room: wire(room), participantId: retry.id };
        }
        if (room.peers.size >= GATHER_PARTICIPANT_LIMIT || (!existing && rooms.size >= 128))
          throw new GatherError("busy");
        const id = randomUUID();
        room.peers.set(id, {
          id,
          memberId: detail.memberId,
          joinedAt: deps.now().toISOString(),
          muted: false,
          userId: input.userId,
          nonce: input.clientNonce,
          seenAt: deps.now().getTime(),
          signals: [],
          cursor: 0,
        });
        rooms.set(input.channelId, room);
        schedule(room);
        return { room: wire(room), participantId: id };
      });
    },
    async poll(input: Target & { after?: number; muted?: boolean }) {
      const parsed = GatherPollInput.safeParse(input);
      if (!parsed.success) throw new GatherError("invalid");
      return locks.withLock(input.channelId, async () => {
        const { room, peer } = await participant(input);
        if (parsed.data.after > peer.cursor) throw new GatherError("invalid");
        peer.seenAt = deps.now().getTime();
        if (input.muted !== undefined) peer.muted = input.muted;
        peer.signals = peer.signals.filter((signal) => signal.seq > parsed.data.after);
        await completed(room);
        // Bot readbacks can await storage; check the caller again before revealing the room.
        await participant(input);
        schedule(room);
        return {
          room: wire(room),
          signals: peer.signals.map(({ seq, fromParticipantId, signal }) => ({
            seq,
            fromParticipantId,
            signal: structuredClone(signal),
          })),
          cursor: peer.cursor,
        };
      });
    },
    async signal(input: Target & { toParticipantId: string; signal: GatherSignalData }) {
      if (!GatherSendSignalInput.safeParse(input).success) throw new GatherError("invalid");
      return locks.withLock(input.channelId, async () => {
        const { room, peer } = await participant(input);
        const target = room.peers.get(input.toParticipantId);
        if (!target || target.id === peer.id) throw new GatherError("not_found");
        if (
          target.signals.length >= GATHER_SIGNAL_LIMIT ||
          JSON.stringify(target.signals).length + JSON.stringify(input.signal).length > 262_144
        )
          throw new GatherError("busy");
        target.signals.push({
          seq: ++target.cursor,
          fromParticipantId: peer.id,
          signal: structuredClone(input.signal),
          expiresAt: deps.now().getTime() + GATHER_HEARTBEAT_MS,
        });
        return { ok: true as const };
      });
    },
    async leave(input: Target) {
      return locks.withLock(input.channelId, async () => {
        const { room } = await current(input.userId, input.channelId);
        if (!room || room.id !== input.roomId) return { ok: true as const };
        const peer = room.peers.get(input.participantId);
        if (peer && peer.userId !== input.userId) throw new GatherError("not_found");
        room.peers.delete(input.participantId);
        if (!room.peers.size) remove(room);
        else schedule(room);
        return { ok: true as const };
      });
    },
    async ask(input: Target & { botId: string; text: string; clientNonce: string }) {
      const parsed = GatherAskInput.safeParse(input);
      if (!parsed.success) throw new GatherError("invalid");
      return locks.withLock(input.channelId, async () => {
        const { room, peer, detail } = await participant(input);
        if (!deps.chat || !deps.executor) throw new GatherError("unavailable");
        const root = await deps.repos.bots.findById(input.botId);
        if (!root || !detail.bots.some((bot) => bot.id === root.id))
          throw new GatherError("not_found");
        if (root.userId !== input.userId) throw new GatherError("forbidden");
        let bot = room.bots.get(root.id);
        if (bot?.requests.has(input.clientNonce)) {
          const previous = bot.requests.get(input.clientNonce)!;
          if (previous.textHash !== createHash("sha256").update(parsed.data.text).digest("hex"))
            throw new GatherError("busy");
          return { room: wire(room) };
        }
        await completed(room);
        if (bot?.status === "running") throw new GatherError("busy");
        if (!bot && room.bots.size >= GATHER_BOT_LIMIT) throw new GatherError("busy");
        if (!bot) {
          const session = await createBotSession(deps.chat, {
            userId: input.userId,
            botId: root.id,
            clientNonce: gatherSessionNonce(input.userId, root.id),
          });
          await deps.repos.bots.initializeTaskSession(session.id, "Gather", GATHER_TASK);
          bot = {
            botId: root.id,
            name: root.name,
            askedByMemberId: peer.memberId,
            status: "idle",
            ownerId: input.userId,
            sessionId: session.id,
            requests: new Map(),
          };
          room.bots.set(root.id, bot);
        }
        await participant(input);
        const prompt = `Answer this explicit request for a shared Gather room. Your final answer will be shared with everyone in the room. Keep it concise.\n\n${parsed.data.text}`;
        const requestNonce = createHash("sha256")
          .update(JSON.stringify([room.id, input.clientNonce]))
          .digest("hex");
        const previous = await deps.repos.messages.findByClientNonce(bot.sessionId, requestNonce);
        if (
          previous &&
          previous.blocks
            .filter((block) => block.kind === "text")
            .map((block) => block.text)
            .join("\n\n") !== prompt
        )
          throw new GatherError("busy");
        const { runId } = await sendMessage(deps.chat, {
          userId: input.userId,
          botId: bot.sessionId,
          text: prompt,
          clientNonce: requestNonce,
        });
        bot.runId = runId;
        bot.question = parsed.data.text;
        bot.status = "running";
        bot.requests.set(input.clientNonce, {
          textHash: createHash("sha256").update(parsed.data.text).digest("hex"),
          runId,
        });
        // Keep transient retry receipts bounded; persisted session nonces remain authoritative.
        if (bot.requests.size > 100) bot.requests.delete(bot.requests.keys().next().value!);
        deps.executor.start(runId, {
          questions: false,
          marketingCards: false,
          appRequests: false,
          autoApprove: false,
          freshStart: true,
        });
        return { room: wire(room) };
      });
    },
    close() {
      for (const room of rooms.values()) remove(room);
    },
  };
}
