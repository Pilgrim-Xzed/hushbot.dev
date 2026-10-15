import type { Bot, ChatPreview } from "@hush/contracts";
import { lastSpoken } from "../message-content";
import type { BotChat } from "../workspace-store";

/** The one `chat.previews` answer, keyed by bot; later answers would only ever be older. */
export function seedPreviews(loaded: readonly ChatPreview[]): Record<string, ChatPreview> {
  const seeded: Record<string, ChatPreview> = {};
  for (const preview of loaded) seeded[preview.botId] = preview;
  return seeded;
}

/**
 * A bot's sidebar preview from what the stream and its snapshot put in the
 * store: its last message that said something, its latest seq, run and
 * control. Null while the store knows nothing about the chat yet, so the
 * seeded preview stands in; a chat the stream started with only silent
 * occurrences keeps the seeded message, which nothing newer has replaced.
 */
export function previewOf(
  botId: string,
  chat: BotChat | undefined,
  seeded?: ChatPreview,
): ChatPreview | null {
  if (!chat) return null;
  if (!chat.loaded && chat.messages.length === 0 && chat.run === null && chat.live === null) {
    return null;
  }
  const latest = chat.messages[chat.messages.length - 1];
  const seq = Math.max(latest?.seq ?? 0, chat.loaded ? 0 : (seeded?.seq ?? 0));
  return {
    botId,
    message: lastSpoken(chat.messages) ?? (chat.loaded ? null : (seeded?.message ?? null)),
    ...(seq > 0 ? { seq } : {}),
    run: chat.run,
    control: chat.control,
  };
}

/** Every bot's preview: the store's where it has one, the seeded answer otherwise. */
export function derivePreviews(
  bots: readonly Bot[],
  seeded: Readonly<Record<string, ChatPreview>>,
  chats: Readonly<Record<string, BotChat>>,
): Record<string, ChatPreview> {
  const previews: Record<string, ChatPreview> = {};
  for (const bot of bots) {
    const preview = previewOf(bot.id, chats[bot.id], seeded[bot.id]) ?? seeded[bot.id];
    if (preview) previews[bot.id] = preview;
  }
  return previews;
}
