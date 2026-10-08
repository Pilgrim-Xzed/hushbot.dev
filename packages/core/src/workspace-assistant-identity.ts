import { createHash } from "node:crypto";
import type { Bot } from "./domain.js";

/** Reserved, opaque identity: never inferred from a bot's editable display name. */
export function workspaceAssistantId(userId: string): string {
  return createHash("sha256").update("hush/workspace-assistant/v1\0").update(userId).digest("hex");
}

export function isWorkspaceAssistant(bot: Pick<Bot, "id" | "userId">): boolean {
  return bot.id === workspaceAssistantId(bot.userId);
}
