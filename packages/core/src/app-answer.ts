import { createHash } from "node:crypto";
import type { AppAnswer, AppRequestBlock, AppResponse } from "@hush/contracts";
import {
  AppAnswerSchema,
  AppReceiptSchema,
  appAnswerText,
  appRequestIsPending,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { requireBot, wireMessage } from "./chat.js";
import type { Message, Schedule } from "./domain.js";

const APP_ANSWER_BLOCK_PREFIX = "app-answer-";

export class AppAnswerError extends Error {
  constructor() {
    super("This app request is no longer available. Refresh the conversation and try again.");
    this.name = "AppAnswerError";
  }
}

export function appAnswerBlockId(answer: Pick<AppAnswer, "blockId">): string {
  const digest = createHash("sha256").update(answer.blockId).digest("hex");
  return `${APP_ANSWER_BLOCK_PREFIX}${digest.slice(0, 64 - APP_ANSWER_BLOCK_PREFIX.length)}`;
}

export interface AnsweredApp {
  message: Message;
  block: AppRequestBlock;
  response: AppResponse;
  text: string;
  signInId?: string;
  source?: Message;
}

function decision(message: Message | null, input: AppAnswer, replay: boolean): AnsweredApp {
  const parsed = AppAnswerSchema.safeParse(input);
  if (!parsed.success || message?.role !== "bot") throw new AppAnswerError();
  const block = message.blocks.find(
    (candidate): candidate is AppRequestBlock =>
      candidate.kind === "app" && candidate.id === parsed.data.blockId,
  );
  if (!block || (!replay && block.response)) throw new AppAnswerError();
  const response: AppResponse = { action: parsed.data.action };
  if (block.response && block.response.action !== response.action) throw new AppAnswerError();
  return { message, block, response, text: appAnswerText(block, response) };
}

/** Runtime options and instruction identify the task; occurrence timestamps do not. */
export function appRequestTask(
  schedule: Schedule,
  runId: string,
): NonNullable<AppRequestBlock["task"]> {
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        schedule.id,
        schedule.botId,
        schedule.instruction,
        schedule.slot ?? null,
        schedule.useComputer,
        schedule.freshStart,
        schedule.effort,
        schedule.model ?? null,
        schedule.days,
        schedule.time,
        schedule.timeZone,
      ]),
    )
    .digest("hex");
  return { scheduleId: schedule.id, runId, fingerprint };
}

async function bindTask(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
  answered: AnsweredApp,
  messages: Message[],
): Promise<AnsweredApp> {
  const task = answered.block.task;
  if (!task) return answered;
  const bot = await deps.repos.bots.findById(botId);
  const schedule = await deps.repos.schedules.findById(botId, task.scheduleId);
  const source = messages.find(
    (message) =>
      message.role === "user" &&
      message.seq < answered.message.seq &&
      message.runId === task.runId &&
      message.scheduleId === task.scheduleId,
  );
  if (
    bot?.templateId !== "cmo" ||
    bot.parentBotId ||
    !schedule?.enabled ||
    answered.message.runId !== task.runId ||
    !source ||
    appRequestTask(schedule, task.runId).fingerprint !== task.fingerprint
  )
    throw new AppAnswerError();
  // A continuation may itself ask for access. Its exact saved text is still the task.
  const text = source.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("\n");
  if (!text || source.blocks.some((block) => block.kind !== "text")) throw new AppAnswerError();
  const resumed = source.blocks.some((block) => block.kind === "text" && block.appReceipt);
  if (!resumed && text !== schedule.instruction) throw new AppAnswerError();
  return {
    ...answered,
    source,
    text: `${answered.text}\n\nResume this saved scheduled task within its existing permissions:\n${text}`,
  };
}

export async function pendingScheduledAppRequests(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
): Promise<AnsweredApp[]> {
  const messages = await deps.repos.messages.listByBot(botId);
  const pending: AnsweredApp[] = [];
  for (const message of messages)
    for (const block of message.blocks) {
      if (
        block.kind !== "app" ||
        !block.task ||
        !appRequestIsPending(messages, message.id, block.id)
      )
        continue;
      try {
        pending.push(
          await bindTask(
            deps,
            botId,
            decision(message, { blockId: block.id, action: "continue" }, false),
            messages,
          ),
        );
      } catch (error) {
        if (!(error instanceof AppAnswerError)) throw error;
      }
    }
  return pending;
}

export async function pendingAppRequestForSchedule(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
  scheduleId: string,
  appId?: AppRequestBlock["appId"],
): Promise<AnsweredApp | null> {
  return (
    (await pendingScheduledAppRequests(deps, botId)).find(
      ({ block }) => block.task?.scheduleId === scheduleId && (!appId || block.appId === appId),
    ) ?? null
  );
}

async function pendingDecision(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
  answer: AppAnswer,
): Promise<AnsweredApp> {
  const messages = await deps.repos.messages.listByBot(botId);
  const message = messages.find((candidate) =>
    candidate.blocks.some((block) => block.kind === "app" && block.id === answer.blockId),
  );
  if (!message || !appRequestIsPending(messages, message.id, answer.blockId))
    throw new AppAnswerError();
  return bindTask(deps, botId, decision(message, answer, false), messages);
}

/** Resolve only an owned idle bot's pending request; input cannot choose the surface. */
export async function requirePendingAppRequest(
  deps: Pick<ChatDeps, "repos">,
  userId: string,
  botId: string,
  blockId: string,
): Promise<AppRequestBlock> {
  const bot = await requireBot(deps, userId, botId);
  if (bot.parentBotId || (await deps.repos.runs.findActiveByBot(botId))) throw new AppAnswerError();
  return (await pendingDecision(deps, botId, { blockId, action: "continue" })).block;
}

export async function appAnswered(
  deps: ChatDeps,
  botId: string,
  answer: AppAnswer,
): Promise<AnsweredApp> {
  const answered = await pendingDecision(deps, botId, answer);
  const bot = await deps.repos.bots.findById(botId);
  const hold = bot ? await deps.repos.computerSignIns.findByUserId(bot.userId) : null;
  return hold?.botId === botId &&
    hold.requestBlockId === answered.block.id &&
    hold.appId === answered.block.appId
    ? { ...answered, signInId: hold.id }
    : answered;
}

/** A replay must match the server-created receipt, never merely a reused nonce. */
export async function replayAppAnswer(
  deps: ChatDeps,
  botId: string,
  existing: Message,
  answer: AppAnswer | undefined,
): Promise<AnsweredApp | null> {
  const recovered = await storedAppAnswer(deps, botId, existing);
  if (!recovered && !answer) return null;
  if (!recovered || !answer) throw new AppAnswerError();
  const proposed = await bindTask(
    deps,
    botId,
    decision(recovered.message, answer, true),
    await deps.repos.messages.listByBot(botId),
  );
  if (
    proposed.block.id !== recovered.block.id ||
    proposed.block.appId !== recovered.block.appId ||
    proposed.response.action !== recovered.response.action ||
    proposed.text !== recovered.text
  )
    throw new AppAnswerError();
  return recovered;
}

/** Reconstruct only an exact durable owner response, including after response-loss/restart. */
export async function storedAppAnswer(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
  existing: Message,
): Promise<AnsweredApp | null> {
  const stored = existing.blocks.length === 1 ? existing.blocks[0] : undefined;
  const recorded = stored?.kind === "text" && stored.id?.startsWith(APP_ANSWER_BLOCK_PREFIX);
  const receipt = stored?.kind === "text" ? stored.appReceipt : undefined;
  if (!recorded && !receipt) return null;
  if (!recorded || !receipt || existing.role !== "user" || stored.marketingReceipt)
    throw new AppAnswerError();
  const parsed = AppReceiptSchema.safeParse(receipt);
  if (!parsed.success) throw new AppAnswerError();
  const answer: AppAnswer = { blockId: parsed.data.blockId, action: parsed.data.response.action };
  const messages = (await deps.repos.messages.listByBot(botId)).filter(
    (message) => message.seq < existing.seq,
  );
  const previous = messages.find((message) =>
    message.blocks.some((block) => block.kind === "app" && block.id === answer.blockId),
  );
  const answered = await bindTask(deps, botId, decision(previous ?? null, answer, true), messages);
  if (
    answered.block.task
      ? existing.scheduleId !== answered.block.task.scheduleId
      : existing.scheduleId || previous?.id !== messages.at(-1)?.id
  )
    throw new AppAnswerError();
  if (
    stored.text !== answered.text ||
    stored.id !== appAnswerBlockId(answer) ||
    parsed.data.appId !== answered.block.appId
  )
    throw new AppAnswerError();
  return { ...answered, ...(parsed.data.signInId ? { signInId: parsed.data.signInId } : {}) };
}

/** Never show an accepted response until its canonical owner message is durable. */
export async function recordAppAnswer(
  deps: ChatDeps,
  botId: string,
  answered: AnsweredApp,
): Promise<void> {
  const updated = structuredClone(answered.message);
  const block = updated.blocks.find(
    (candidate): candidate is AppRequestBlock =>
      candidate.kind === "app" && candidate.id === answered.block.id,
  );
  if (!block) throw new AppAnswerError();
  block.response = structuredClone(answered.response);
  await deps.repos.messages.update(updated);
  const saved = (await deps.repos.messages.listByBot(botId)).find(
    (message) => message.id === updated.id,
  );
  const savedBlock = saved?.blocks.find(
    (candidate): candidate is AppRequestBlock =>
      candidate.kind === "app" && candidate.id === answered.block.id,
  );
  if (
    !saved ||
    savedBlock?.appId !== answered.block.appId ||
    savedBlock.response?.action !== answered.response.action
  )
    throw new AppAnswerError();
  await deps.events.append(botId, (seq) => ({
    type: "message.updated",
    seq,
    message: wireMessage(saved),
  }));
}
