import type { Message, MessageBlock } from "@hush/contracts";
import { narrationBoundary } from "@hush/contracts";

export { narrationBoundary };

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
