import type { AgentCard, Bot } from "@hush/contracts";
import { botArt } from "./lib/bot-identity";

export function CardBotAvatars({ card, bots }: { card: AgentCard; bots: readonly Bot[] }) {
  const assigned = bots.filter((bot) => !bot.parentBotId && card.assignedBotIds.includes(bot.id));
  return (
    <span className="card-bot-avatars" aria-hidden="true">
      {assigned.slice(0, 3).map((bot) => (
        <img key={bot.id} src={botArt(bot)} alt="" />
      ))}
    </span>
  );
}
