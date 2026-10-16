import type { Message, MessageBlock } from "@hush/contracts";
import { isWorkingTool, narrationBoundary } from "@hush/contracts";

export { narrationBoundary };

/** How a bot reply's words sit in the conversation. Indices are into its blocks. */
export interface ReplyLayout {
  /** Text blocks the conversation shows as the bot's messages. */
  said: ReadonlySet<number>;
  /** Where the folded steps sit: the first working tool call, or -1 when it did none. */
  stepsAt: number;
  /** What the fold holds, in order: the working calls and the notes written between them. */
  steps: readonly number[];
}

/** A card that closes the reply: nothing works on after it. */
const closesReply = (block: MessageBlock): boolean =>
  block.kind === "question" ||
  (block.kind === "marketing" && !block.auto) ||
  block.kind === "app" ||
  block.kind === "seo" ||
  block.kind === "coding" ||
  (block.kind === "tool" && !isWorkingTool(block));

/**
 * A reply reads like a colleague's messages, not a log of its work: what the
 * bot said before its first working tool call (a line on what it is about to
 * do) and its answer after the last one are messages; the words between are
 * working notes, folded with the calls into one line of steps. Live, words
 * after the first call wait, since another call may follow them, unless a card
 * already closes the reply. A settled reply with no answer keeps its last note
 * as one: those were the last words it said.
 */
export function replyLayout(blocks: readonly MessageBlock[], active = false): ReplyLayout {
  const first = blocks.findIndex(isWorkingTool);
  const said = new Set<number>();
  if (first < 0) {
    blocks.forEach((block, at) => {
      if (block.kind === "text") said.add(at);
    });
    return { said, stepsAt: -1, steps: [] };
  }
  const last = narrationBoundary(blocks);
  const closedAt = blocks.findIndex((block, at) => at > last && closesReply(block));
  const notes = new Set<number>();
  blocks.forEach((block, at) => {
    if (block.kind !== "text") return;
    if (at < first) said.add(at);
    else if (at < last) notes.add(at);
    else if (!active || (closedAt >= 0 && at < closedAt)) said.add(at);
  });
  const answered = [...said].some((at) => at > last);
  const lastNote = [...notes].at(-1);
  if (!active && !answered && lastNote !== undefined) {
    notes.delete(lastNote);
    said.add(lastNote);
  }
  const steps: number[] = [];
  for (let at = first; at <= last; at += 1) {
    const block = blocks[at];
    if (block && (isWorkingTool(block) || notes.has(at))) steps.push(at);
  }
  return { said, stepsAt: first, steps };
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
