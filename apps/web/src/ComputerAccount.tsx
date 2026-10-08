import type { Bot } from "@hush/contracts";
import { botArt } from "./lib/bot-identity";
import type { WorkspaceCards } from "./lib/workspace-cards";
import { ResourceIcon } from "./resource-ui";

const money = (cents: number) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(cents / 100);

/** The selected parent bot's assigned card balances, never its provider account's cash balance. */
export function ComputerAccount({
  bot,
  model,
  onCards,
  onMailbox,
}: {
  bot: Bot;
  bots: readonly Bot[];
  model: WorkspaceCards;
  onCards: () => void;
  onMailbox: () => void;
}) {
  const assigned =
    model.cards?.filter(
      (card) =>
        card.assignedBotIds.includes(bot.id) &&
        card.status !== "closed" &&
        card.status !== "closing",
    ) ?? [];
  const available =
    model.cards?.filter(
      (card) =>
        card.assignedBotIds.length === 0 && card.status !== "closed" && card.status !== "closing",
    ) ?? [];
  const balance = assigned.reduce((total, card) => total + card.balanceCents, 0);
  const ready = model.status?.connected && model.cards !== null;
  const pending = model.preparing
    ? "Preparing sandbox card…"
    : model.loading
      ? "Loading cards…"
      : model.setupPending
        ? model.setupPending === "verification"
          ? "Sandbox verification pending"
          : "Sandbox payment setup pending"
        : model.error
          ? "Cards couldn’t load"
          : !model.status?.available
            ? "Cards aren’t connected"
            : !model.status.connected
              ? "Card setup pending"
              : "No cards assigned yet";
  return (
    <section className="computer-account" aria-label={`${bot.name} account`}>
      <div className="computer-account-heading">
        <span>Cards</span>
        <button type="button" className="text-btn" onClick={onCards}>
          Manage cards <ResourceIcon kind="arrow" />
        </button>
      </div>
      <div className="computer-account-profile">
        <img src={botArt(bot)} alt="" />
        <div>
          <strong>{bot.name}</strong>
          <span>Shared with its task sessions</span>
        </div>
        {model.status?.mode === "sandbox" ? (
          <span className="computer-account-test">Test</span>
        ) : null}
      </div>
      <div className="computer-wallet-balance">
        <span>Card balance</span>
        {ready && assigned.length > 0 ? (
          <>
            <strong>{money(balance)}</strong>
            <small>
              Across {assigned.length} assigned {assigned.length === 1 ? "card" : "cards"}
            </small>
          </>
        ) : (
          <>
            <strong className="computer-wallet-empty">{pending}</strong>
            {model.error ? (
              <button
                type="button"
                className="text-btn"
                disabled={model.loading}
                onClick={() => void model.refresh()}
              >
                Try again
              </button>
            ) : null}
          </>
        )}
      </div>
      {assigned.length > 0 ? (
        <ul className="computer-wallet-cards">
          {assigned.map((card) => (
            <li key={card.id}>
              <button type="button" aria-label={`Manage card ${card.last4}`} onClick={onCards}>
                <span className="computer-wallet-card-icon">
                  <ResourceIcon kind="cards" />
                </span>
                <span className="computer-wallet-card-title">
                  <strong>···· {card.last4}</strong>
                  <small>
                    Limit {money(card.limitCents)}
                    {card.type === "single_use" ? " · Single use" : ""}
                    {card.assignedBotIds.length > 1 ? ` · ${card.assignedBotIds.length} bots` : ""}
                  </small>
                </span>
                <span className="computer-wallet-card-value">
                  {money(card.balanceCents)}
                  <small>
                    {card.status === "open" ? "Available" : card.status.replaceAll("_", " ")}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {available.length ? (
        <button type="button" className="computer-wallet-available" onClick={onCards}>
          <ResourceIcon kind="cards" />
          <span>
            {available.length} workspace{" "}
            {available.length === 1 ? "card available" : "cards available"}
            <small>Assign to bots</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      ) : null}
      <button type="button" className="computer-account-mailbox" onClick={onMailbox}>
        <ResourceIcon kind="mailbox" />
        <span>Mailbox</span>
        <small>Shared workspace inbox </small>
        <ResourceIcon kind="arrow" />
      </button>
    </section>
  );
}
