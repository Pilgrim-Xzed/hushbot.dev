import { MarketingBlockSchema } from "@hush/contracts";
import { briefDigest, isBriefUnset } from "./bot-templates.js";
import { cmoPageId } from "./cmo-structure.js";
import type { Bot, Message } from "./domain.js";
import type { Repos } from "./repos.js";

/** Initial setup is delegated by a server-owned field, never by conversational text. */
export function cmoAutopilotSetup(messages: readonly Message[], bot: Bot): boolean {
  if (bot.templateId !== "cmo" || bot.parentBotId) return false;
  let firstOwner: Message | undefined;
  for (const message of messages) {
    if (message.botId !== bot.id) continue;
    if (message.role === "user" && !message.scheduleId) {
      if (!firstOwner || message.seq < firstOwner.seq) firstOwner = message;
    }
    if (message.role !== "bot") continue;
    for (const block of message.blocks) {
      if (block.kind !== "marketing" || block.card.type !== "plan") continue;
      const parsed = MarketingBlockSchema.safeParse(block);
      if (!parsed.success) continue;
      const plan = parsed.data;
      if (plan.auto?.by === "autopilot") return false;
      if (
        plan.response?.action === "confirm" &&
        plan.response.version === plan.version &&
        plan.response.snapshot.type === "plan"
      )
        return false;
    }
  }
  return (
    firstOwner?.blocks.some(
      (block) => block.kind === "text" && block.cmoSetupIntent === "autopilot",
    ) ?? false
  );
}

/** Only a successful write in this run can become a saved setup receipt. */
export async function savedSetupPage(
  deps: { repos: Repos },
  bot: Bot,
  cardType: "brief" | "plan",
  written: ReadonlyMap<string, number>,
): Promise<{ spaceId: string; pageId: string; revision: number } | null> {
  if (bot.templateId !== "cmo" || bot.parentBotId || !bot.templateSpaceId) return null;
  const current = await deps.repos.bots.findById(bot.id);
  if (
    !current ||
    current.userId !== bot.userId ||
    current.parentBotId ||
    current.templateId !== "cmo" ||
    current.templateSetup !== "ready" ||
    current.templateSpaceId !== bot.templateSpaceId
  )
    return null;
  const pageId = cmoPageId(bot.templateSpaceId, cardType === "brief" ? "brief" : "campaign");
  const revision = written.get(pageId);
  if (!revision || !Number.isSafeInteger(revision) || revision < 2) return null;
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team || team.ownerId !== bot.userId) return null;
  const space = await deps.repos.spaces.findById(team.id, bot.templateSpaceId);
  if (!space || space.teamId !== team.id) return null;
  const page = await deps.repos.pages.findById(team.id, pageId);
  if (
    !page ||
    page.teamId !== team.id ||
    page.spaceId !== space.id ||
    page.revision !== revision ||
    page.updatedBy !== "bot" ||
    !page.body.trim()
  )
    return null;
  if (cardType === "plan") {
    // Recurring work needs real product facts, including when setup resumes in
    // a later run. An owner-corrected brief remains the product's source of truth.
    const brief = await deps.repos.pages.findById(team.id, cmoPageId(space.id, "brief"));
    if (
      !brief ||
      brief.teamId !== team.id ||
      brief.spaceId !== space.id ||
      !Number.isSafeInteger(brief.revision) ||
      brief.revision < 2 ||
      isBriefUnset(briefDigest(brief.body))
    )
      return null;
  }
  return { spaceId: space.id, pageId, revision };
}
