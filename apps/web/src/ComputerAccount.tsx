import type { Bot } from "@hush/contracts";
import { createMemo, For, Show } from "solid-js";
import { botArt } from "./lib/bot-identity";
import type { WorkspaceCards } from "./lib/workspace-cards";
import { ResourceIcon } from "./resource-ui";

const money = (cents: number) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(cents / 100);

/** The selected parent bot's assigned card balances, never its provider account's cash balance. */
export function ComputerAccount(props: {
  bot: Bot;
  bots: readonly Bot[];
  model: WorkspaceCards;
  onCards: () => void;
  onMailbox: () => void;
}) {
  const assigned = createMemo(
    () =>
      props.model.cards?.filter(
        (card) =>
          card.assignedBotIds.includes(props.bot.id) &&
          card.status !== "closed" &&
          card.status !== "closing",
      ) ?? [],
  );
  const available = createMemo(
    () =>
      props.model.cards?.filter(
        (card) =>
          card.assignedBotIds.length === 0 && card.status !== "closed" && card.status !== "closing",
      ) ?? [],
  );
  const balance = () => assigned().reduce((total, card) => total + card.balanceCents, 0);
  const ready = () => props.model.status?.connected && props.model.cards !== null;
  const pending = () =>
    props.model.preparing
      ? "Preparing sandbox card…"
      : props.model.loading
        ? "Loading cards…"
        : props.model.setupPending
          ? props.model.setupPending === "verification"
            ? "Sandbox verification pending"
            : "Sandbox payment setup pending"
          : props.model.error
            ? "Cards couldn’t load"
            : !props.model.status?.available
              ? "Cards aren’t connected"
              : !props.model.status.connected
                ? "Card setup pending"
                : "No cards assigned yet";
  return (
    <section class="computer-account" aria-label={`${props.bot.name} account`}>
      <div class="computer-account-heading">
        <span>Cards</span>
        <button type="button" class="text-btn" onClick={() => props.onCards()}>
          Manage cards <ResourceIcon kind="arrow" />
        </button>
      </div>
      <div class="computer-account-profile">
        <img src={botArt(props.bot)} alt="" />
        <div>
          <strong>{props.bot.name}</strong>
          <span>Shared with its task sessions</span>
        </div>
        <Show when={props.model.status?.mode === "sandbox"}>
          <span class="computer-account-test">Test</span>
        </Show>
      </div>
      <div class="computer-wallet-balance">
        <span>Card balance</span>
        <Show
          when={ready() && assigned().length > 0}
          fallback={
            <>
              <strong class="computer-wallet-empty">{pending()}</strong>
              <Show when={props.model.error}>
                <button
                  type="button"
                  class="text-btn"
                  disabled={props.model.loading}
                  onClick={() => void props.model.refresh()}
                >
                  Try again
                </button>
              </Show>
            </>
          }
        >
          <strong>{money(balance())}</strong>
          <small>
            Across {assigned().length} assigned {assigned().length === 1 ? "card" : "cards"}
          </small>
        </Show>
      </div>
      <Show when={assigned().length > 0}>
        <ul class="computer-wallet-cards">
          <For each={assigned()}>
            {(card) => (
              <li>
                <button
                  type="button"
                  aria-label={`Manage card ${card.last4}`}
                  onClick={() => props.onCards()}
                >
                  <span class="computer-wallet-card-icon">
                    <ResourceIcon kind="cards" />
                  </span>
                  <span class="computer-wallet-card-title">
                    <strong>···· {card.last4}</strong>
                    <small>
                      Limit {money(card.limitCents)}
                      {card.type === "single_use" ? " · Single use" : ""}
                      {card.assignedBotIds.length > 1
                        ? ` · ${card.assignedBotIds.length} bots`
                        : ""}
                    </small>
                  </span>
                  <span class="computer-wallet-card-value">
                    {money(card.balanceCents)}
                    <small>
                      {card.status === "open" ? "Available" : card.status.replaceAll("_", " ")}
                    </small>
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={available().length}>
        <button type="button" class="computer-wallet-available" onClick={() => props.onCards()}>
          <ResourceIcon kind="cards" />
          <span>
            {available().length} workspace{" "}
            {available().length === 1 ? "card available" : "cards available"}
            <small>Assign to bots</small>
          </span>
          <ResourceIcon kind="arrow" />
        </button>
      </Show>
      <button type="button" class="computer-account-mailbox" onClick={() => props.onMailbox()}>
        <ResourceIcon kind="mailbox" />
        <span>Mailbox</span>
        <small>Shared workspace inbox </small>
        <ResourceIcon kind="arrow" />
      </button>
    </section>
  );
}
