import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { ChatStarters } from "./ChatStarters";
import { CMO_STARTER_IDS, CMO_WORKFLOWS } from "./cmo-workflows";

test("a CMO's empty chat offers the daily queue and what shipped beside planning", () => {
  const onPick = vi.fn();
  render(() => <ChatStarters templateId="cmo" onPick={onPick} />);
  const starters = within(screen.getByRole("region", { name: "Conversation starters" }));
  expect(starters.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Plan a campaign",
    "Review today's queue",
    "What shipped",
  ]);
  fireEvent.click(starters.getByRole("button", { name: "Review today's queue" }));
  const queue = CMO_WORKFLOWS.find((workflow) => workflow.id === "queue");
  expect(onPick).toHaveBeenCalledExactlyOnceWith(queue?.text);
});

test("every starter chip is a workflow the composer's Start work menu also offers", () => {
  const ids = CMO_WORKFLOWS.map((workflow) => workflow.id);
  for (const id of CMO_STARTER_IDS) expect(ids).toContain(id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("an ordinary bot keeps the general starters", () => {
  render(() => <ChatStarters onPick={() => {}} />);
  expect(
    within(screen.getByRole("region", { name: "Conversation starters" }))
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Think it through", "Make a plan", "Explore a question"]);
});
