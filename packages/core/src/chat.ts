import { randomUUID } from "node:crypto";
import type {
  LiveRun,
  MessageBlock,
  QuestionBlock,
  Bot as WireBot,
  Message as WireMessage,
  Run as WireRun,
} from "@hush/contracts";
import {
  BOT_TASK_MAX_LENGTH,
  DEFAULT_TASK_SESSION_NAME,
  introductionBlocks,
  questionText,
} from "@hush/contracts";
import type { Bot, Message, Run } from "./domain.js";
import { requireEntitlement } from "./entitlements.js";
import type { BotEvents } from "./events.js";
import type { LiveRuns } from "./live-runs.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";
import { isWorkspaceAssistant } from "./workspace-assistant-identity.js";

export interface ChatDeps {
  repos: Repos;
  events: BotEvents;
  now: () => Date;
  /** Shared with the executor so send/claim/stop sequences are atomic. */
  locks: BotLocks;
}

/** Thrown when the target bot does not exist or belongs to another user. */
export class BotNotFoundError extends Error {
  constructor() {
    super("Bot not found");
    this.name = "BotNotFoundError";
  }
}

/** Thrown when a send arrives while the bot is already working. */
export class RunActiveError extends Error {
  constructor() {
    super("A run is already active");
    this.name = "RunActiveError";
  }
}

/** A copy: a wire message never aliases the blocks a run is still writing. */
export function wireMessage(message: Message): WireMessage {
  return {
    id: message.id,
    seq: message.seq,
    role: message.role,
    blocks: structuredClone(message.blocks),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.scheduleId ? { scheduleId: message.scheduleId } : {}),
    ...(message.inference ? { inference: message.inference } : {}),
    createdAt: message.createdAt.toISOString(),
  };
}

export function wireRun(run: Run): WireRun {
  return {
    id: run.id,
    status: run.status,
    ...(run.error ? { error: run.error } : {}),
    createdAt: run.createdAt.toISOString(),
  };
}

/** Wire bot — never carries userId. */
export function wireBot(bot: Bot): WireBot {
  return {
    id: bot.id,
    name: bot.name,
    description: bot.description,
    character: bot.character,
    computerType: "cloud",
    ...(bot.parentBotId ? { parentBotId: bot.parentBotId } : {}),
    ...(bot.task !== undefined ? { task: bot.task } : {}),
    createdAt: bot.createdAt.toISOString(),
    ...(isWorkspaceAssistant(bot) ? { isWorkspaceAssistant: true } : {}),
  };
}

/** A message's prose: its text blocks in order, as the model and a parent task read it. */
export function messageText(message: Pick<Message, "blocks">): string {
  return message.blocks
    .filter((block): block is Extract<MessageBlock, { kind: "text" }> => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

/**
 * A message as the model reads it in later turns: its prose and any question
 * it asked, in order, so a reply that was only a question still counts.
 */
export function historyText(message: Pick<Message, "blocks">): string {
  return message.blocks
    .flatMap((block) =>
      block.kind === "text" ? [block.text] : block.kind === "question" ? [questionText(block)] : [],
    )
    .join("\n\n")
    .trim();
}

export async function requireBot(
  deps: Pick<ChatDeps, "repos">,
  userId: string,
  botId: string,
): Promise<Bot> {
  const bot = await deps.repos.bots.findById(botId);
  if (!bot || bot.userId !== userId) throw new BotNotFoundError();
  return bot;
}

/**
 * The gate for booting a bot's computer (any surface): ownership first, so
 * someone else's bot stays indistinguishable from a missing one, then the
 * plan. Throws BotNotFoundError or SubscriptionRequiredError.
 */
export async function requireComputerStart(
  deps: Pick<ChatDeps, "repos" | "now">,
  userId: string,
  botId: string,
): Promise<Bot> {
  const bot = await requireBot(deps, userId, botId);
  await requireEntitlement(deps, userId, { kind: "start_computer" });
  return bot;
}

export interface ChatSnapshot {
  messages: Message[];
  cursor: number;
  run: Run | null;
  /** The reply in flight, so a chat opened mid-run shows it at once. */
  live: LiveRun | null;
}

export async function getChat(
  deps: ChatDeps & { liveRuns: LiveRuns },
  input: { userId: string; botId: string },
): Promise<ChatSnapshot> {
  await requireBot(deps, input.userId, input.botId);
  // Cursor first: anything appended after this point replays from it, and
  // clients upsert messages by id. The running reply is not in the event log
  // at all; it is handed out whole here and healed live.
  const cursor = await deps.events.latestSeq(input.botId);
  const messages = await deps.repos.messages.listByBot(input.botId);
  const active = await deps.repos.runs.findActiveByBot(input.botId);
  const run = active ?? (await deps.repos.runs.findLatestByBot(input.botId));
  return { messages, cursor, run, live: deps.liveRuns.get(input.botId) };
}

/** Bounded chat data for the current user's bots, without reading their histories. */
export async function listChatPreviews(
  deps: ChatDeps,
  userId: string,
): Promise<{ botId: string; message: Message | null; run: Run | null }[]> {
  const bots = await deps.repos.bots.listByUserId(userId);
  return Promise.all(
    bots.map(async (bot) => {
      const [message, active] = await Promise.all([
        deps.repos.messages.findLatestByBot(bot.id),
        deps.repos.runs.findActiveByBot(bot.id),
      ]);
      const run = active ?? (await deps.repos.runs.findLatestByBot(bot.id));
      return { botId: bot.id, message, run };
    }),
  );
}

/**
 * Stores the user message, creates the queued run, and announces both.
 * Retried sends (same clientNonce) return the original run without
 * duplicating anything. The caller starts the executor.
 */
export async function sendMessage(
  deps: ChatDeps,
  input: {
    userId: string;
    botId: string;
    text: string;
    clientNonce: string;
    answering?: QuestionAnswer;
  },
): Promise<{ runId: string; replayed: boolean; bot?: Bot }> {
  // Ownership first, so someone else's bot stays indistinguishable from a missing one.
  const bot = await requireBot(deps, input.userId, input.botId);
  const result = await enqueueUserMessage(deps, {
    bot,
    text: input.text,
    clientNonce: input.clientNonce,
    ...(input.answering ? { answering: input.answering } : {}),
  });
  const updated = bot.parentBotId ? await deps.repos.bots.findById(bot.id) : null;
  return { ...result, ...(updated ? { bot: updated } : {}) };
}

/** First message only; the repository guards against concurrent/manual title changes. */
async function initializeSessionFromMessage(deps: ChatDeps, bot: Bot, message: Message) {
  if (
    !bot.parentBotId ||
    message.seq !== 1 ||
    message.scheduleId ||
    bot.name !== DEFAULT_TASK_SESSION_NAME ||
    bot.task
  )
    return;
  const task = message.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  if (!task) return;
  const firstLine =
    task
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() ?? task;
  const firstSentence = firstLine.split(/[.!?](?:\s|$)/).find((part) => part.trim()) ?? firstLine;
  const words = firstSentence
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 8)
    .join(" ")
    .replace(/[\s.!?,;:…]+$/u, "");
  const name =
    words.length > 56 ? `${words.slice(0, 55).trimEnd()}…` : words || DEFAULT_TASK_SESSION_NAME;
  await deps.repos.bots.initializeTaskSession(bot.id, name, task.slice(0, BOT_TASK_MAX_LENGTH));
}

/** The open question an owner's message answers, and the options it picked (none: own words). */
export interface QuestionAnswer {
  blockId: string;
  selected: readonly number[];
}

/** The bot's message asking the question an owner's message answers, and that question. */
interface AnsweredQuestion {
  message: Message;
  block: QuestionBlock;
  selected: readonly number[];
}

/**
 * The question `answering` names, when it is still open in the bot's latest
 * message and the picks fit it. Anything else (a stale or answered question,
 * picks it doesn't offer, a failed read) is null: the owner's message sends
 * either way, and only the card's record of the pick is lost.
 */
async function questionAnswered(
  deps: ChatDeps,
  botId: string,
  answering: QuestionAnswer,
): Promise<AnsweredQuestion | null> {
  const latest = await deps.repos.messages.findLatestByBot(botId).catch(() => null);
  if (latest?.role !== "bot") return null;
  const block = latest.blocks.find(
    (candidate): candidate is QuestionBlock =>
      candidate.kind === "question" && candidate.id === answering.blockId,
  );
  if (!block || block.answer || !picksFit(block, answering.selected)) return null;
  return { message: latest, block, selected: answering.selected };
}

/** Marks the question answered and announces it; a failed write only loses the card's record. */
async function recordAnswer(deps: ChatDeps, botId: string, answered: AnsweredQuestion) {
  const { message, block } = answered;
  try {
    block.answer = { selected: [...answered.selected] };
    await deps.repos.messages.update(message);
    await deps.events.append(botId, (seq) => ({
      type: "message.updated",
      seq,
      message: wireMessage(message),
    }));
  } catch {
    // Never a reason to refuse the owner's message.
  }
}

/** Distinct options the question offers: at most one unless it allows several. */
function picksFit(block: QuestionBlock, selected: readonly number[]): boolean {
  if (!block.multiple && selected.length > 1) return false;
  if (new Set(selected).size !== selected.length) return false;
  return selected.every(
    (index) => Number.isInteger(index) && index >= 0 && index < block.options.length,
  );
}

/**
 * The one path a user-role message takes into a bot's chat, whether its owner
 * sent it (`sendMessage`) or a schedule fired it (`scheduleId` set). Callers
 * resolve the bot first; ownership is theirs to check. Throws
 * SubscriptionRequiredError or RunActiveError. The caller starts the executor.
 * `answering` marks the open question the message answers; it never makes the
 * send fail.
 */
export async function enqueueUserMessage(
  deps: ChatDeps,
  input: {
    bot: Bot;
    text: string;
    clientNonce: string;
    scheduleId?: string;
    answering?: QuestionAnswer;
  },
): Promise<{ runId: string; replayed: boolean }> {
  const { bot } = input;
  // Gated on the bot owner's plan before anything is written, replays and heals included.
  // The lock makes the nonce/active checks and the creates one atomic step
  // against concurrent sends and the executor's claim.
  return deps.locks.withLock(bot.id, async () => {
    await requireEntitlement(deps, bot.userId, { kind: "send" });
    const existing = await deps.repos.messages.findByClientNonce(bot.id, input.clientNonce);
    if (existing?.runId) {
      await initializeSessionFromMessage(deps, bot, existing);
      // Heal a send that crashed between message and run creation: recreate
      // the run the stored message already points at, and let it start. Never
      // beside another active run: the claim would refuse the newcomer and
      // leave it queued, blocking every later send.
      const run = await deps.repos.runs.findById(existing.runId);
      if (!run) {
        if (await deps.repos.runs.findActiveByBot(bot.id)) throw new RunActiveError();
        await deps.repos.runs.create({
          id: existing.runId,
          botId: bot.id,
          status: "queued",
          createdAt: deps.now(),
        });
        return { runId: existing.runId, replayed: false };
      }
      return { runId: existing.runId, replayed: true };
    }
    if (await deps.repos.runs.findActiveByBot(bot.id)) throw new RunActiveError();
    // A fresh send only: a replay's answer was recorded when it first arrived.
    // Found now, while the question is still the latest message, and marked
    // only once the owner's message and its run are stored: a send that fails
    // leaves the question open for the next try, never showing a pick that no
    // message in the chat made.
    const answered = input.answering ? await questionAnswered(deps, bot.id, input.answering) : null;

    const runId = randomUUID();
    const createdAt = deps.now();
    const message = await deps.repos.messages.append(bot.id, (seq) => ({
      id: randomUUID(),
      botId: bot.id,
      seq,
      role: "user",
      blocks: [{ kind: "text", text: input.text }],
      runId,
      clientNonce: input.clientNonce,
      ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
      createdAt,
    }));
    await initializeSessionFromMessage(deps, bot, message);
    await deps.repos.runs.create({ id: runId, botId: bot.id, status: "queued", createdAt });
    // Announced just ahead of the message, so the card is answered as it arrives.
    if (answered) await recordAnswer(deps, bot.id, answered);
    await deps.events.append(bot.id, (seq) => ({
      type: "message.created",
      seq,
      message: wireMessage(message),
    }));
    return { runId, replayed: false };
  });
}

/**
 * Stores a new bot's introduction as its first message when the bot is
 * created: the greeting and open question its new chat opens on, built here
 * from the shared template and never from client text. No run and no model.
 * Root bots only, and only into an empty chat, so a retry never doubles it.
 * Null when nothing was stored.
 */
export async function introduceBot(deps: ChatDeps, bot: Bot): Promise<Message | null> {
  if (bot.parentBotId || isWorkspaceAssistant(bot)) return null;
  return deps.locks.withLock(bot.id, async () => {
    if (await deps.repos.messages.findLatestByBot(bot.id)) return null;
    const message = await deps.repos.messages.append(bot.id, (seq) => ({
      id: randomUUID(),
      botId: bot.id,
      seq,
      role: "bot",
      blocks: introductionBlocks(bot),
      createdAt: deps.now(),
    }));
    await deps.events.append(bot.id, (seq) => ({
      type: "message.created",
      seq,
      message: wireMessage(message),
    }));
    return message;
  });
}

/**
 * Closes out runs left queued/running by a previous process (crash or kill):
 * their transient events are pruned, a reply left mid-way keeps the blocks it
 * reached with any running tool marked stopped, and a terminal event is
 * appended so clients and the active-run guard recover. Called once at API
 * startup.
 */
export async function reconcileStaleRuns(deps: ChatDeps): Promise<void> {
  for (const run of await deps.repos.runs.listActive()) {
    await deps.locks.withLock(run.botId, async () => {
      const fresh = await deps.repos.runs.findById(run.id);
      if (!fresh || (fresh.status !== "queued" && fresh.status !== "running")) return;
      await deps.events.pruneTransient(run.botId, run.id);
      const reply = (await deps.repos.messages.listByBot(run.botId)).findLast(
        (message) => message.role === "bot" && message.runId === run.id,
      );
      if (reply?.blocks.some((block) => block.kind === "tool" && block.status === "running")) {
        reply.blocks = reply.blocks.map((block) =>
          block.kind === "tool" && block.status === "running"
            ? { ...block, status: "stopped" }
            : block,
        );
        await deps.repos.messages.update(reply);
        await deps.events.append(run.botId, (seq) => ({
          type: "message.updated",
          seq,
          message: wireMessage(reply),
        }));
      }
      fresh.status = "cancelled";
      fresh.finishedAt = deps.now();
      await deps.repos.runs.update(fresh);
      await deps.events.append(run.botId, (seq) => ({
        type: "run.cancelled",
        seq,
        runId: run.id,
      }));
    });
  }
}
