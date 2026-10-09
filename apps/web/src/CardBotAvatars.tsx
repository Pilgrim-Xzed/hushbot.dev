import type { AgentCard, Bot } from "@hush/contracts";
import { createMemo, For } from "solid-js";
import { botArt } from "./lib/bot-identity";

export function CardBotAvatars(props: { card: AgentCard; bots: readonly Bot[] }) {
  const assigned = createMemo(() =>
    props.bots
      .filter((bot) => !bot.parentBotId && props.card.assignedBotIds.includes(bot.id))
      .slice(0, 3),
  );
  return (
    <span class="card-bot-avatars" aria-hidden="true">
      <For each={assigned()}>{(bot) => <img src={botArt(bot)} alt="" />}</For>
    </span>
  );
}
