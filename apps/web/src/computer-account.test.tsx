import type { AgentCard, Bot } from "@hush/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ComputerAccount } from "./ComputerAccount";
import type { WorkspaceCards } from "./lib/workspace-cards";

afterEach(cleanup);
const BOT: Bot = {
  id: "account-parent",
  name: "Scout",
  character: "scout",
  computerType: "container",
  description: "",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const card = (
  id: string,
  balanceCents: number,
  assignedBotIds: string[],
  status: AgentCard["status"] = "open",
): AgentCard => ({
  id,
  last4: id,
  expiry: null,
  limitCents: 10000,
  balanceCents,
  assignedBotIds,
  status,
  type: "multi_use",
  testMode: true,
});
const model = (cards: AgentCard[]): WorkspaceCards => ({
  ownerId: "test-account",
  status: {
    available: true,
    mode: "sandbox",
    connected: true,
    setupConfigured: false,
    onboardingStatus: null,
  },
  cards,
  loading: false,
  preparing: false,
  setupPending: null,
  error: "",
  refresh: vi.fn(),
  setCards: vi.fn(),
});

test("Card balance sums only this parent's assigned open cards, never workspace cash or other bot cards", () => {
  const onCards = vi.fn();
  const onMailbox = vi.fn();
  render(
    <ComputerAccount
      bot={BOT}
      bots={[BOT]}
      model={model([
        card("4242", 1200, [BOT.id]),
        card("8181", 3250, [BOT.id, "another-bot"]),
        card("2323", 50000, []),
        card("1717", 9000, ["another-bot"]),
        card("3131", 5000, [BOT.id], "closed"),
      ])}
      onCards={onCards}
      onMailbox={onMailbox}
    />,
  );
  const account = within(screen.getByRole("region", { name: "Scout account" }));
  expect(account.getByText("Card balance")).toBeTruthy();
  expect(account.getByText("$44.50")).toBeTruthy();
  expect(account.getByText("Across 2 assigned cards")).toBeTruthy();
  expect(account.queryByText("$500.00")).toBeNull();
  expect(account.queryByRole("button", { name: "Manage card 3131" })).toBeNull();
  fireEvent.click(account.getByRole("button", { name: /1 workspace card available/ }));
  expect(onCards).toHaveBeenCalledOnce();
  fireEvent.click(account.getByRole("button", { name: /Mailbox/ }));
  expect(onMailbox).toHaveBeenCalledOnce();
});

test("an unassigned workspace card is discoverable without pretending the selected bot owns its balance", () => {
  render(
    <ComputerAccount
      bot={BOT}
      bots={[BOT]}
      model={model([card("4242", 10000, [])])}
      onCards={vi.fn()}
      onMailbox={vi.fn()}
    />,
  );
  expect(screen.getByText("No cards assigned yet")).toBeTruthy();
  expect(screen.queryByText("$100.00")).toBeNull();
  expect(screen.getByText("1 workspace card available")).toBeTruthy();
});
