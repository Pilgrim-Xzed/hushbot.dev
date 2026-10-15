import type { AgentHistoryMessage } from "./agent.js";
import { BotNotFoundError, historyText, modelHistoryText, requireBot } from "./chat.js";
import type { Bot } from "./domain.js";
import type { Repos } from "./repos.js";

const THREAD_CONTEXT_MESSAGES = 20;
const THREAD_CONTEXT_CHARACTERS = 32_000;
const THREAD_CONTEXT_DEPTH = 8;

/** Source ids never authorize access: check the source and its root against the owner. */
export async function readThreadSource(
  deps: { repos: Repos },
  userId: string,
  botId: string,
  messageId: string,
) {
  const source = await requireBot(deps, userId, botId);
  const parent = source.parentBotId ? await requireBot(deps, userId, source.parentBotId) : source;
  if (parent.parentBotId) throw new BotNotFoundError();
  const messages = await deps.repos.messages.listByBot(source.id);
  const index = messages.findIndex((message) => message.id === messageId);
  const message = messages[index];
  if (message?.role !== "bot" || message.outcome || !historyText(message))
    throw new BotNotFoundError();
  if (message.runId) {
    const run = await deps.repos.runs.findById(message.runId);
    if (!run || run.botId !== source.id || run.status === "queued" || run.status === "running")
      throw new BotNotFoundError();
  }
  return { source, parent, message, messages: messages.slice(0, index + 1) };
}

/**
 * Read bounded ancestry as model history only. Nothing is copied into chat,
 * so source review cards cannot become actionable again in another session.
 */
export async function threadContext(deps: { repos: Repos }, bot: Bot) {
  let current = bot;
  let identity = bot;
  let turns: AgentHistoryMessage[] = [];
  const seen = new Set([bot.id]);
  for (let depth = 0; depth < THREAD_CONTEXT_DEPTH; depth += 1) {
    if (!current.threadSourceBotId || !current.threadSourceMessageId) break;
    if (seen.has(current.threadSourceBotId)) throw new BotNotFoundError();
    seen.add(current.threadSourceBotId);
    const source = await readThreadSource(
      deps,
      bot.userId,
      current.threadSourceBotId,
      current.threadSourceMessageId,
    );
    if (source.parent.id !== bot.parentBotId) throw new BotNotFoundError();
    identity = {
      ...bot,
      name: source.parent.name,
      description: source.parent.description,
      character: source.parent.character,
    };
    turns = [
      ...source.messages
        .filter((message) => message.outcome === undefined)
        .map(
          (message): AgentHistoryMessage => ({
            role: message.role === "user" ? "user" : "assistant",
            text: modelHistoryText(message),
          }),
        )
        .filter((message) => message.text.length > 0),
      ...turns,
    ];
    current = source.source;
  }
  let remaining = THREAD_CONTEXT_CHARACTERS;
  const history: AgentHistoryMessage[] = [];
  for (const turn of turns.slice(-THREAD_CONTEXT_MESSAGES).reverse()) {
    if (remaining <= 0) break;
    const text = turn.text.slice(0, remaining);
    remaining -= text.length;
    history.unshift({ ...turn, text });
  }
  return { identity, history };
}
