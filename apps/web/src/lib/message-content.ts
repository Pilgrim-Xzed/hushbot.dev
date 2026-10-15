import type { Message, MessageBlock } from "@hush/contracts";

/** Tools that hand the reply to the owner: the bot's words before them are its lead-in, not narration. */
const INTERACTION_TOOLS = new Set([
  "ask",
  "present_marketing",
  "request_app",
  "present_seo",
  "present_coding",
]);

/**
 * Where the bot's narration ends: the index of its last working tool call.
 * Words before it told what it was doing; words after it are its answer.
 * -1 when it called no such tool, so every word is its answer.
 */
export function narrationBoundary(blocks: readonly MessageBlock[]): number {
  return blocks.findLastIndex(
    (block) => block.kind === "tool" && !INTERACTION_TOOLS.has(block.name),
  );
}

/** A message of a scheduled occurrence that had nothing to say: its instruction, or its wordless reply. */
export function isSilent(message: Pick<Message, "outcome">): boolean {
  return message.outcome !== undefined;
}

/** The latest message that said something: a silent occurrence since does not move the conversation on. */
export function lastSpoken(messages: readonly Message[]): Message | undefined {
  return messages.findLast((message) => !isSilent(message));
}

/**
 * User-facing content is the bot's final response after its last tool call.
 * Keep non-prose blocks and their identities for review and activity renderers.
 * Live prose waits until the run settles, since another tool may follow it.
 */
export function visibleMessageBlocks(
  message: Pick<Message, "blocks"> & Partial<Pick<Message, "role">>,
  active = false,
): readonly MessageBlock[] {
  if (message.role === "user") return message.blocks;
  const boundary = narrationBoundary(message.blocks);
  return message.blocks.filter(
    (block, index) => block.kind !== "text" || (!active && index > boundary),
  );
}
