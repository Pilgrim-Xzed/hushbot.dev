import { createHash } from "node:crypto";
import type { Bot } from "./domain.js";

export const GATHER_TASK =
  "Answer only the current explicit request. Your final answer is shared with a Gather room. Keep it concise.";

/** One retained audit conversation per owner bot; every run excludes earlier Gather history. */
export function gatherSessionNonce(userId: string, botId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["hush-gather", userId, botId]))
    .digest("hex");
}

/** The same deterministic blank-session key used by createBotSession; survives API restarts. */
export function isGatherSession(bot: Pick<Bot, "id" | "userId" | "parentBotId">): boolean {
  if (!bot.parentBotId) return false;
  const expected = createHash("sha256")
    .update(
      JSON.stringify([
        "hush-subtask",
        bot.userId,
        bot.parentBotId,
        gatherSessionNonce(bot.userId, bot.parentBotId),
      ]),
    )
    .digest("hex");
  return bot.id === expected;
}
