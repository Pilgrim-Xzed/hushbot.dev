import type { Message, Run, RunStatus } from "@hush/contracts";

export type MessageReceipt = {
  delivery: "sent" | "read";
  runStatus: Exclude<RunStatus, "done"> | null;
};

/**
 * Stored messages prove delivery; only a matching durable bot reply proves it was read.
 * A schedule's instruction was never sent by the owner, so it carries no receipt.
 */
export function getMessageReceipt(
  message: Message,
  messages: readonly Message[],
  run: Run | null,
): MessageReceipt | null {
  if (message.role !== "user" || message.scheduleId !== undefined) return null;
  const replied = Boolean(
    message.runId &&
      messages.some(
        (reply) =>
          reply.role === "bot" &&
          reply.runId === message.runId &&
          reply.seq > message.seq &&
          hasReplyContent(reply),
      ),
  );
  return receiptFor(message, run, replied);
}

/** Derive the transcript's receipts once, in linear work, when its durable messages change. */
export function getMessageReceipts(
  messages: readonly Message[],
  run: Run | null,
): (MessageReceipt | null)[] {
  const replies = new Map<string, number>();
  for (const message of messages) {
    if (message.role === "bot" && message.runId && hasReplyContent(message)) {
      replies.set(message.runId, Math.max(replies.get(message.runId) ?? 0, message.seq));
    }
  }
  return messages.map((message) => {
    if (message.role !== "user" || message.scheduleId !== undefined) return null;
    const replied = Boolean(message.runId && (replies.get(message.runId) ?? 0) > message.seq);
    return receiptFor(message, run, replied);
  });
}

function hasReplyContent(message: Message): boolean {
  return message.blocks.some((block) => {
    if (block.kind === "text") return block.text.trim().length > 0;
    if (block.kind === "steps") return block.steps.length > 0;
    return (
      block.kind === "image" ||
      block.kind === "question" ||
      block.kind === "marketing" ||
      block.kind === "app" ||
      block.kind === "workflow"
    );
  });
}

function receiptFor(message: Message, run: Run | null, replied: boolean): MessageReceipt {
  return {
    delivery: replied ? "read" : "sent",
    runStatus: run && run.id === message.runId && run.status !== "done" ? run.status : null,
  };
}
