import { randomUUID } from "node:crypto";
import type {
  AppAnswer,
  CmoSetupIntent,
  LiveRun,
  MarketingAnswer,
  MessageBlock,
  QuestionBlock,
  RunReason,
  ToolStatus,
  Bot as WireBot,
  Message as WireMessage,
  Run as WireRun,
} from "@hush/contracts";
import {
  appRequestSummary,
  appRequestText,
  BOT_TASK_MAX_LENGTH,
  CmoSetupIntentSchema,
  cmoSetupInstruction,
  DEFAULT_TASK_SESSION_NAME,
  introductionBlocks,
  marketingSummary,
  marketingText,
  narrationBoundary,
  normalizeProductUrl,
  questionText,
} from "@hush/contracts";
import {
  AppAnswerError,
  appAnswerBlockId,
  appAnswered,
  recordAppAnswer,
  replayAppAnswer,
  storedAppAnswer,
} from "./app-answer.js";
import type { Bot, Message, Run } from "./domain.js";
import { requireEntitlement, SubscriptionRequiredError } from "./entitlements.js";
import type { BotEvents } from "./events.js";
import type { LiveRuns } from "./live-runs.js";
import type { BotLocks } from "./locks.js";
import {
  MarketingAnswerError,
  marketingAnswerBlockId,
  marketingAnswered,
  recordMarketingAnswer,
  replayMarketingAnswer,
  storedMarketingAnswer,
} from "./marketing-answer.js";
import type { Repos } from "./repos.js";
import { productResearchPrompt, settleWorkflow } from "./research.js";
import { parseAllowedUrl } from "./url-policy.js";
import { isWorkspaceAssistant } from "./workspace-assistant-identity.js";

export { AppAnswerError } from "./app-answer.js";
export { MarketingAnswerError } from "./marketing-answer.js";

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

/**
 * Thrown when a retried send reuses a nonce with other words, another site or
 * another card: the stored message stands, and nothing of either is repeated.
 */
export class SendMismatchError extends Error {
  constructor() {
    super("That retry doesn't match the message it repeats");
    this.name = "SendMismatchError";
  }
}

/** Thrown when a send, a run or a schedule targets an archived task session. */
export class BotArchivedError extends Error {
  constructor() {
    super("This task is archived");
    this.name = "BotArchivedError";
  }
}

/**
 * Thrown when a site message carries no public website address a root CMO
 * bot may read. The message never names the address.
 */
export class SiteUrlError extends Error {
  constructor() {
    super("Use a public website address.");
    this.name = "SiteUrlError";
  }
}

// Keep exact retries of setup messages stored before automatic brief/plan setup.
const LEGACY_AUTOPILOT_SETUP =
  "Prepare my product brief and an ongoing marketing plan for review. Help me set up autopilot for suitable channels. Before anything publishes, let me confirm the destination and publishing limits.";

export class CmoSetupError extends Error {
  constructor() {
    super("That setup choice is unavailable. Refresh and try again.");
    this.name = "CmoSetupError";
  }
}

/** The one block a site message holds. */
export const SITE_BLOCK_ID = "site";

/** A copy: a wire message never aliases the blocks a run is still writing. */
export function wireMessage(message: Message): WireMessage {
  return {
    id: message.id,
    seq: message.seq,
    role: message.role,
    blocks: structuredClone(message.blocks),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.scheduleId ? { scheduleId: message.scheduleId } : {}),
    ...(message.outcome ? { outcome: message.outcome } : {}),
    ...(message.inference ? { inference: message.inference } : {}),
    ...(message.contextTokens !== undefined ? { contextTokens: message.contextTokens } : {}),
    createdAt: message.createdAt.toISOString(),
  };
}

export function wireRun(run: Run): WireRun {
  return {
    id: run.id,
    status: run.status,
    ...(run.error ? { error: run.error } : {}),
    ...(run.outcome ? { outcome: run.outcome } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    ...(run.steps !== undefined ? { steps: run.steps } : {}),
    ...(run.tokens !== undefined ? { tokens: run.tokens } : {}),
    ...(run.stopRequestedAt ? { stopRequestedAt: run.stopRequestedAt.toISOString() } : {}),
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
    ...(bot.templateId ? { templateId: bot.templateId } : {}),
    ...(bot.templateSpaceId ? { templateSpaceId: bot.templateSpaceId } : {}),
    ...(bot.templateSetup ? { templateSetup: bot.templateSetup } : {}),
    computerType: "cloud",
    ...(bot.parentBotId ? { parentBotId: bot.parentBotId } : {}),
    ...(bot.threadSourceBotId ? { threadSourceBotId: bot.threadSourceBotId } : {}),
    ...(bot.threadSourceMessageId ? { threadSourceMessageId: bot.threadSourceMessageId } : {}),
    ...(bot.task !== undefined ? { task: bot.task } : {}),
    ...(bot.archivedAt ? { archivedAt: bot.archivedAt.toISOString() } : {}),
    createdAt: bot.createdAt.toISOString(),
    ...(isWorkspaceAssistant(bot) ? { isWorkspaceAssistant: true } : {}),
  };
}

/**
 * A message's prose: its text blocks in order, as the model and a parent
 * task read it. A site block reads as the research instruction the server
 * builds from it; a workflow block is the server's own record and says
 * nothing.
 */
export function messageText(message: Pick<Message, "blocks">): string {
  return message.blocks
    .flatMap((block) =>
      block.kind === "text"
        ? [block.text]
        : block.kind === "site"
          ? [productResearchPrompt(block.url)]
          : block.kind === "marketing"
            ? [marketingSummary(block)]
            : block.kind === "app"
              ? [appRequestSummary(block)]
              : block.kind === "coding"
                ? ["Repository coding task"]
                : block.kind === "seo"
                  ? ["Repository SEO review"]
                  : [],
    )
    .join("\n\n")
    .trim();
}

/**
 * A message's prose and structured context, including any question it asked,
 * in order, so a reply that was only a question still counts.
 */
export function historyText(message: Pick<Message, "blocks">): string {
  return message.blocks
    .flatMap((block) =>
      block.kind === "text"
        ? [block.text]
        : block.kind === "site"
          ? [productResearchPrompt(block.url)]
          : block.kind === "question"
            ? [questionText(block)]
            : block.kind === "marketing"
              ? [marketingText(block)]
              : block.kind === "app"
                ? [appRequestText(block)]
                : block.kind === "coding"
                  ? [
                      `Coding task ${block.taskId}. Read code_status for current progress and verified results; this card is not approval.`,
                    ]
                  : block.kind === "seo"
                    ? [
                        `Repository SEO ${block.purpose}${block.changeId ? `: ${block.changeId}` : ""}. Read seo_get for current status; this card is not approval.`,
                      ]
                    : [],
    )
    .join("\n\n")
    .trim();
}

/**
 * Model history keeps the final answer, with call statuses separate from the
 * bot's claims. No tool input or result is reconstructed.
 * Display summaries keep using historyText, so this record never becomes a
 * thread title or makes a tool-only reply count as visible conversation.
 */
export function modelHistoryText(message: Pick<Message, "role" | "blocks">): string {
  if (message.role === "user") return historyText(message);
  const boundary = narrationBoundary(message.blocks);
  const answer = historyText({
    blocks: message.blocks.filter((block, index) => block.kind !== "text" || index > boundary),
  });
  const activity = new Map<string, { name: string; status: ToolStatus; count: number }>();
  for (const block of message.blocks) {
    if (block.kind !== "tool") continue;
    const key = JSON.stringify([block.name, block.status]);
    const recorded = activity.get(key);
    if (recorded) recorded.count += 1;
    else activity.set(key, { name: block.name, status: block.status, count: 1 });
  }
  if (activity.size === 0) return answer;
  return [
    answer,
    `Recorded tool activity: ${JSON.stringify([...activity.values()])}. A complete status means the tool returned without a reported error, not that an external outcome was verified. Tool inputs, results and screenshots are not retained in this history; their absence does not show that past work was invented. This record was never shown to the owner: when you need a result again, check again instead of mentioning that it is missing.`,
  ]
    .filter(Boolean)
    .join("\n\n");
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
  /** Internal only: a durable owner decision whose interrupted run can now continue. */
  recoveredRunId?: string;
}

export async function getChat(
  deps: ChatDeps & { liveRuns: LiveRuns },
  input: { userId: string; botId: string },
): Promise<ChatSnapshot> {
  await requireBot(deps, input.userId, input.botId);
  const recoveredRunId = await recoverInteractiveSend(deps, input.userId, input.botId);
  // Cursor first: anything appended after this point replays from it, and
  // clients upsert messages by id. The running reply is not in the event log
  // at all; it is handed out whole here and healed live.
  const cursor = await deps.events.latestSeq(input.botId);
  const messages = await deps.repos.messages.listByBot(input.botId);
  const active = await deps.repos.runs.findActiveByBot(input.botId);
  const run = active ?? (await deps.repos.runs.findLatestByBot(input.botId));
  return {
    messages,
    cursor,
    run,
    live: deps.liveRuns.get(input.botId),
    ...(recoveredRunId ? { recoveredRunId } : {}),
  };
}

/** Repair only the latest owner decision; never resume old work after a later message. */
async function recoverInteractiveSend(
  deps: ChatDeps,
  userId: string,
  botId: string,
): Promise<string | null> {
  return deps.locks.withLock(botId, async () => {
    // Under the lock: a shelved task replays no owner decision into a new run.
    if ((await deps.repos.bots.findById(botId))?.archivedAt) return null;
    const latest = await deps.repos.messages.findLatestByBot(botId);
    if (latest?.role !== "user" || !latest.runId) return null;
    const marketing = await storedMarketingAnswer(deps, botId, latest);
    const app = await storedAppAnswer(deps, botId, latest);
    if (!marketing && !app) return null;
    if (marketing && app) throw new AppAnswerError();
    if (marketing && !marketing.block.response) await recordMarketingAnswer(deps, botId, marketing);
    if (app && !app.block.response) await recordAppAnswer(deps, botId, app);
    let run = await deps.repos.runs.findById(latest.runId);
    if (!run) {
      if (await deps.repos.runs.findActiveByBot(botId)) return null;
      try {
        await requireEntitlement(deps, userId, { kind: "send" });
      } catch (error) {
        // Reading remains available after a plan expires. The recorded owner
        // decision is real; starting more work still needs an active plan.
        if (error instanceof SubscriptionRequiredError) return null;
        throw error;
      }
      run = { id: latest.runId, botId, status: "queued", createdAt: latest.createdAt };
      await deps.repos.runs.create(run);
      await deps.events.append(botId, (seq) => ({
        type: "message.created",
        seq,
        message: wireMessage(latest),
      }));
    }
    return run.status === "queued" ? run.id : null;
  });
}

/**
 * Bounded chat data for the current user's bots, without reading their
 * histories: the latest message that said something, the chat's latest seq
 * (a silent occurrence's pair counts there, so a client can tell it read),
 * and the run.
 */
export async function listChatPreviews(
  deps: ChatDeps,
  userId: string,
): Promise<{ botId: string; message: Message | null; seq?: number; run: Run | null }[]> {
  // Archived task sessions are shelved: nothing about them needs the owner's attention.
  const bots = (await deps.repos.bots.listByUserId(userId)).filter((bot) => !bot.archivedAt);
  return Promise.all(
    bots.map(async (bot) => {
      const [latest, active] = await Promise.all([
        deps.repos.messages.findLatestByBot(bot.id),
        deps.repos.runs.findActiveByBot(bot.id),
      ]);
      const message =
        latest?.outcome === undefined
          ? latest
          : await deps.repos.messages.findLatestByBot(bot.id, { spoken: true });
      const run = active ?? (await deps.repos.runs.findLatestByBot(bot.id));
      return { botId: bot.id, message, ...(latest ? { seq: latest.seq } : {}), run };
    }),
  );
}

/**
 * Stores the user message, creates the queued run, and announces both.
 * Retried sends (same clientNonce) return the original run without
 * duplicating anything. The caller starts the executor. `messageId` is the
 * stored user message, the same on a replay.
 */
export async function sendMessage(
  deps: ChatDeps,
  input: {
    userId: string;
    botId: string;
    text: string;
    clientNonce: string;
    /** The website the owner hands their bot; stored as a site block instead of the text. */
    site?: string;
    setupIntent?: CmoSetupIntent;
    answering?: QuestionAnswer;
    marketingAnswer?: MarketingAnswer;
    appAnswer?: AppAnswer;
  },
): Promise<{ runId: string; messageId: string; replayed: boolean; bot?: Bot }> {
  // Ownership first, so someone else's bot stays indistinguishable from a missing one.
  const bot = await requireBot(deps, input.userId, input.botId);
  const result = await enqueueUserMessage(deps, {
    bot,
    text: input.text,
    clientNonce: input.clientNonce,
    ...(input.site !== undefined ? { site: input.site } : {}),
    ...(input.setupIntent ? { setupIntent: input.setupIntent } : {}),
    ...(input.answering ? { answering: input.answering } : {}),
    ...(input.marketingAnswer ? { marketingAnswer: input.marketingAnswer } : {}),
    ...(input.appAnswer ? { appAnswer: input.appAnswer } : {}),
  });
  const updated = bot.parentBotId ? await deps.repos.bots.findById(bot.id) : null;
  return { ...result, ...(updated ? { bot: updated } : {}) };
}

/** First message only; the repository guards against concurrent/manual title changes. */
async function initializeSessionFromMessage(deps: ChatDeps, bot: Bot, message: Message) {
  if (
    !bot.parentBotId ||
    bot.threadSourceMessageId ||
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
 * message (a silent scheduled occurrence since does not close it) and the
 * picks fit it. Anything else (a stale or answered question, picks it
 * doesn't offer, a failed read) is null: the owner's message sends either
 * way, and only the card's record of the pick is lost.
 */
async function questionAnswered(
  deps: ChatDeps,
  botId: string,
  answering: QuestionAnswer,
): Promise<AnsweredQuestion | null> {
  const latest = await deps.repos.messages
    .findLatestByBot(botId, { spoken: true })
    .catch(() => null);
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
 * The canonical address a site message stores: a public website address
 * (`normalizeProductUrl`) the bot may fetch (`parseAllowedUrl`), handed by
 * the owner to a root CMO bot. Anything else is refused without naming it.
 */
function acceptedSiteUrl(bot: Bot, site: string, scheduled: boolean): string {
  const url = normalizeProductUrl(site);
  if (!url || !parseAllowedUrl(url) || scheduled || bot.templateId !== "cmo" || bot.parentBotId) {
    throw new SiteUrlError();
  }
  return url;
}

/**
 * The one path a user-role message takes into a bot's chat, whether its owner
 * sent it (`sendMessage`) or a schedule fired it (`scheduleId` set). Callers
 * resolve the bot first; ownership is theirs to check. Throws
 * BotArchivedError, SubscriptionRequiredError, RunActiveError,
 * SendMismatchError or SiteUrlError. The caller starts the executor.
 * `answering` marks the open question the message answers; it never makes
 * the send fail. `site` makes the message a site block (the address, never
 * the text) and the run a research run.
 */
export async function enqueueUserMessage(
  deps: ChatDeps,
  input: {
    bot: Bot;
    text: string;
    clientNonce: string;
    scheduleId?: string;
    site?: string;
    setupIntent?: CmoSetupIntent;
    answering?: QuestionAnswer;
    marketingAnswer?: MarketingAnswer;
    appAnswer?: AppAnswer;
  },
): Promise<{ runId: string; messageId: string; replayed: boolean }> {
  const { bot } = input;
  // Gated on the bot owner's plan before anything is written, replays and heals included.
  // The lock makes the nonce/active checks and the creates one atomic step
  // against concurrent sends and the executor's claim.
  return deps.locks.withLock(bot.id, async () => {
    // Read again under the lock: an archive that landed since the caller's read closes the chat,
    // replays and heals included.
    if ((await deps.repos.bots.findById(bot.id))?.archivedAt) throw new BotArchivedError();
    await requireEntitlement(deps, bot.userId, { kind: "send" });
    if (
      input.setupIntent !== undefined &&
      (!CmoSetupIntentSchema.safeParse(input.setupIntent).success ||
        bot.templateId !== "cmo" ||
        bot.parentBotId ||
        input.scheduleId ||
        input.answering ||
        input.marketingAnswer ||
        input.appAnswer)
    )
      throw new CmoSetupError();
    if (
      input.appAnswer &&
      (input.answering ||
        input.marketingAnswer ||
        input.scheduleId ||
        input.site !== undefined ||
        bot.parentBotId)
    )
      throw new AppAnswerError();
    if (input.marketingAnswer && (input.answering || input.scheduleId || input.site !== undefined))
      throw new MarketingAnswerError();
    // Checked before anything is read or written: a refused address leaves no trace.
    const site =
      input.site === undefined
        ? null
        : acceptedSiteUrl(bot, input.site, input.scheduleId !== undefined);
    const existing = await deps.repos.messages.findByClientNonce(bot.id, input.clientNonce);
    if (existing?.runId) {
      const setup = existing.blocks.find((block) => block.kind === "text" && block.cmoSetupIntent);
      const storedIntent = setup?.kind === "text" ? setup.cmoSetupIntent : undefined;
      if (storedIntent !== input.setupIntent) throw new CmoSetupError();
      if (storedIntent) {
        const original = existing.blocks[0];
        if (
          setup?.kind !== "text" ||
          (setup.text !== cmoSetupInstruction(storedIntent) &&
            !(storedIntent === "autopilot" && setup.text === LEGACY_AUTOPILOT_SETUP)) ||
          (site
            ? original?.kind !== "site" || original.url !== site
            : original?.kind !== "text" || original.text !== input.text)
        )
          throw new CmoSetupError();
      }
      const marketing = await replayMarketingAnswer(deps, bot.id, existing, input.marketingAnswer);
      const app = await replayAppAnswer(deps, bot.id, existing, input.appAnswer);
      // A nonce reused with other words or another site is a bug, never a quiet
      // replay. Card answers were checked above, block for block; here the
      // stored first block must be the retry's text, or its site.
      if (!marketing && !app) {
        const original = existing.blocks[0];
        const same = site
          ? original?.kind === "site" && original.url === site
          : original?.kind === "text" && original.text === input.text;
        if (!same) throw new SendMismatchError();
      }
      await initializeSessionFromMessage(deps, bot, existing);
      // Heal a send that crashed between message and run creation: recreate
      // the run the stored message already points at, and let it start. Never
      // beside another active run: the claim would refuse the newcomer and
      // leave it queued, blocking every later send.
      const run = await deps.repos.runs.findById(existing.runId);
      if ((marketing || app || storedIntent) && !run) {
        const latest = await deps.repos.messages.findLatestByBot(bot.id);
        if (latest?.id !== existing.id) {
          if (app) throw new AppAnswerError();
          if (storedIntent) throw new CmoSetupError();
          throw new MarketingAnswerError();
        }
      }
      if (!run && (await deps.repos.runs.findActiveByBot(bot.id))) throw new RunActiveError();
      if (marketing) await recordMarketingAnswer(deps, bot.id, marketing);
      if (app) await recordAppAnswer(deps, bot.id, app);
      if (!run) {
        await deps.repos.runs.create({
          id: existing.runId,
          botId: bot.id,
          status: "queued",
          createdAt: deps.now(),
        });
      }
      if (marketing || app) {
        await deps.events.append(bot.id, (seq) => ({
          type: "message.created",
          seq,
          message: wireMessage(existing),
        }));
      }
      return { runId: existing.runId, messageId: existing.id, replayed: run !== null };
    }
    if (await deps.repos.runs.findActiveByBot(bot.id)) throw new RunActiveError();
    if (
      input.setupIntent &&
      (await deps.repos.messages.listByBot(bot.id)).some((message) => message.role === "user")
    )
      throw new CmoSetupError();
    // A fresh send only: a replay's answer was recorded when it first arrived.
    // Found now, while the question is still the latest message, and marked
    // only once the owner's message and its run are stored: a send that fails
    // leaves the question open for the next try, never showing a pick that no
    // message in the chat made.
    const answered = input.answering ? await questionAnswered(deps, bot.id, input.answering) : null;
    const marketing = input.marketingAnswer
      ? await marketingAnswered(deps, bot.id, input.marketingAnswer)
      : null;
    const app = input.appAnswer ? await appAnswered(deps, bot.id, input.appAnswer) : null;

    const runId = randomUUID();
    const createdAt = deps.now();
    const message = await deps.repos.messages.append(bot.id, (seq) => ({
      id: randomUUID(),
      botId: bot.id,
      seq,
      role: "user",
      blocks: [
        marketing
          ? {
              kind: "text",
              id: marketingAnswerBlockId({
                blockId: marketing.block.id,
                version: marketing.block.version,
              }),
              text: marketing.text,
              marketingReceipt: {
                blockId: marketing.block.id,
                response: structuredClone(marketing.response),
              },
            }
          : app
            ? {
                kind: "text",
                id: appAnswerBlockId({ blockId: app.block.id }),
                text: app.text,
                appReceipt: {
                  blockId: app.block.id,
                  appId: app.block.appId,
                  response: structuredClone(app.response),
                  ...(app.signInId ? { signInId: app.signInId } : {}),
                },
              }
            : site
              ? { kind: "site", id: SITE_BLOCK_ID, url: site }
              : { kind: "text", text: input.text },
        ...(input.setupIntent
          ? [
              {
                kind: "text" as const,
                text: cmoSetupInstruction(input.setupIntent),
                cmoSetupIntent: input.setupIntent,
              },
            ]
          : []),
      ],
      runId,
      clientNonce: input.clientNonce,
      ...(app?.block.task
        ? { scheduleId: app.block.task.scheduleId }
        : input.scheduleId
          ? { scheduleId: input.scheduleId }
          : {}),
      createdAt,
    }));
    await initializeSessionFromMessage(deps, bot, message);
    if (marketing) await recordMarketingAnswer(deps, bot.id, marketing);
    if (app) await recordAppAnswer(deps, bot.id, app);
    await deps.repos.runs.create({ id: runId, botId: bot.id, status: "queued", createdAt });
    // Announced just ahead of the message, so the card is answered as it arrives.
    if (answered) await recordAnswer(deps, bot.id, answered);
    await deps.events.append(bot.id, (seq) => ({
      type: "message.created",
      seq,
      message: wireMessage(message),
    }));
    return { runId, messageId: message.id, replayed: false };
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

/** A tool call or a workflow a crashed run left running. */
const leftRunning = (block: MessageBlock): boolean =>
  (block.kind === "tool" || block.kind === "workflow") && block.status === "running";

/** Why a run with no driver in this process is closed out: somebody's Stop (the owner, a parent, paused work, an outdated computer) or a restart. Codes only. */
export type StrandedCause = Extract<
  RunReason,
  "owner_stop" | "parent_stop" | "paused" | "runtime_outdated" | "process_restart"
>;

/**
 * Closes out a run that has no driver in this process. The caller holds the
 * bot lock and has checked the run is still queued/running. Its transient
 * events are pruned, a reply left mid-way keeps the blocks it reached with any
 * running tool marked stopped (nobody knows whether it finished) and any
 * running workflow settled as stopped, and the run is cancelled with its
 * terminal event: stopped/<cause> when somebody chose to end it,
 * incomplete/process_restart when a restart found it.
 */
export async function closeStrandedRun(
  deps: ChatDeps,
  run: Run,
  cause: StrandedCause,
): Promise<void> {
  await deps.events.pruneTransient(run.botId, run.id);
  const reply = (await deps.repos.messages.listByBot(run.botId)).findLast(
    (message) => message.role === "bot" && message.runId === run.id,
  );
  if (reply?.blocks.some(leftRunning)) {
    reply.blocks = reply.blocks.map((block) => {
      if (block.kind === "tool" && block.status === "running")
        return { ...block, status: "stopped" };
      if (block.kind !== "workflow" || block.status !== "running") return block;
      const stopped = structuredClone(block);
      settleWorkflow(stopped, "stopped");
      return stopped;
    });
    await deps.repos.messages.update(reply);
    await deps.events.append(run.botId, (seq) => ({
      type: "message.updated",
      seq,
      message: wireMessage(reply),
    }));
  }
  const outcome = cause === "process_restart" ? "incomplete" : "stopped";
  run.status = "cancelled";
  run.outcome = outcome;
  run.reason = cause;
  run.finishedAt = deps.now();
  await deps.repos.runs.update(run);
  await deps.events.append(run.botId, (seq) => ({
    type: "run.cancelled",
    seq,
    runId: run.id,
    outcome,
    reason: cause,
  }));
}

/** Closes out runs left queued/running by a previous process (crash or kill). Called once at API startup. */
export async function reconcileStaleRuns(deps: ChatDeps): Promise<void> {
  for (const run of await deps.repos.runs.listActive()) {
    await deps.locks.withLock(run.botId, async () => {
      const fresh = await deps.repos.runs.findById(run.id);
      if (!fresh || (fresh.status !== "queued" && fresh.status !== "running")) return;
      await closeStrandedRun(deps, fresh, "process_restart");
    });
  }
}
