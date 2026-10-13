import { createHash } from "node:crypto";
import type { AppAnswer, AppRequestBlock, AppResponse } from "@hush/contracts";
import { AppAnswerSchema, AppReceiptSchema, appAnswerText } from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { requireBot, wireMessage } from "./chat.js";
import type { Message } from "./domain.js";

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

/** The latest request only; input cannot select a different app or computer surface. */
export async function requirePendingAppRequest(
  deps: Pick<ChatDeps, "repos">,
  userId: string,
  botId: string,
  blockId: string,
): Promise<AppRequestBlock> {
  const bot = await requireBot(deps, userId, botId);
  if (bot.parentBotId || (await deps.repos.runs.findActiveByBot(botId))) throw new AppAnswerError();
  return decision(
    await deps.repos.messages.findLatestByBot(botId),
    { blockId, action: "continue" },
    false,
  ).block;
}

export async function appAnswered(
  deps: ChatDeps,
  botId: string,
  answer: AppAnswer,
): Promise<AnsweredApp> {
  return decision(await deps.repos.messages.findLatestByBot(botId), answer, false);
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
  const proposed = decision(recovered.message, answer, true);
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
  if (
    !recorded ||
    !receipt ||
    existing.role !== "user" ||
    existing.scheduleId ||
    stored.marketingReceipt
  )
    throw new AppAnswerError();
  const parsed = AppReceiptSchema.safeParse(receipt);
  if (!parsed.success) throw new AppAnswerError();
  const answer: AppAnswer = { blockId: parsed.data.blockId, action: parsed.data.response.action };
  const previous = (await deps.repos.messages.listByBot(botId))
    .filter((message) => message.seq < existing.seq)
    .at(-1);
  const answered = decision(previous ?? null, answer, true);
  if (
    stored.text !== answered.text ||
    stored.id !== appAnswerBlockId(answer) ||
    parsed.data.appId !== answered.block.appId
  )
    throw new AppAnswerError();
  return answered;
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
