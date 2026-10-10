import { findPlan } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import type { NewBot } from "./NewBotChat";
import { NewBotChat } from "./NewBotChat";
import { flush } from "./test-solid";

const PLAN = findPlan("classified");

function renderNewBot(overrides: Partial<Parameters<typeof NewBotChat>[0]> = {}) {
  const props = {
    plan: PLAN,
    character: "hush" as const,
    onCreate: vi.fn(async (_bot: NewBot) => {}),
    onPlans: vi.fn(),
    ...overrides,
  };
  render(() => <NewBotChat {...props} />);
  return props;
}

const nameField = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Bot name" });
const createButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Create" });

test("a new bot is who it will be and nothing else: a name, a look and Create", () => {
  renderNewBot();
  expect(document.activeElement).toBe(nameField());
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  expect(createButton().disabled).toBe(false);
  // No conversation yet: no greeting, question, starters or composer.
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.queryByRole("region", { name: "Conversation starters" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: /^Message / })).toBeNull();
  expect(screen.getAllByRole("textbox")).toEqual([nameField()]);

  fireEvent.input(nameField(), { target: { value: "  Field notes " } });
  expect(screen.getByRole("heading", { name: "Field notes" })).toBeTruthy();
});

test("Create saves the bot under its typed name, or its look's when left empty", async () => {
  const props = renderNewBot();
  fireEvent.click(screen.getByRole("radio", { name: "Scout" }));
  fireEvent.click(createButton());
  await flush(2);
  expect(props.onCreate).toHaveBeenLastCalledWith({ name: "Scout", character: "scout" });

  fireEvent.input(nameField(), { target: { value: "  Field notes " } });
  fireEvent.click(createButton());
  await flush(2);
  expect(props.onCreate).toHaveBeenLastCalledWith({ name: "Field notes", character: "scout" });
  expect(props.onCreate).toHaveBeenCalledTimes(2);
});

test("the mascot is the picker: the arrows turn through the looks, round and back, and say who each is", async () => {
  const props = renderNewBot();
  const who = () => document.querySelector(".new-bot-who")?.textContent;
  const figure = () => document.querySelector(".new-bot-figure .pet-mascot")?.getAttribute("src");
  expect(who()).toBe("Hush · Calm and discreet");

  fireEvent.click(screen.getByRole("button", { name: "Next look" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Lens" }).checked).toBe(true);
  expect(who()).toBe("Lens · Analytical and precise");
  expect(figure()).toBe("/assets/bots/lens-confidential.png");

  // Back past the first look comes round to the last.
  fireEvent.click(screen.getByRole("button", { name: "Previous look" }));
  fireEvent.click(screen.getByRole("button", { name: "Previous look" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Patch" }).checked).toBe(true);
  expect(who()).toBe("Patch · Hands-on and practical");

  fireEvent.click(createButton());
  await flush(2);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({ name: "Patch", character: "patch" });
});

test("Enter in the name field creates, once, and Create waits while the bot is saved", async () => {
  let finish!: () => void;
  const props = renderNewBot({
    onCreate: vi.fn(
      (_bot: NewBot) =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    ),
  });
  fireEvent.input(nameField(), { target: { value: "Patchwork" } });
  fireEvent.submit(nameField().form as HTMLFormElement);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({ name: "Patchwork", character: "hush" });
  expect(createButton().disabled).toBe(true);
  fireEvent.submit(nameField().form as HTMLFormElement);
  expect(props.onCreate).toHaveBeenCalledOnce();

  finish();
  await flush(2);
  expect(createButton().disabled).toBe(false);
});

test("a full plan says so with a way to the plans, and Create can be tried again", async () => {
  const props = renderNewBot({
    onCreate: vi
      .fn(async (_bot: NewBot) => {})
      .mockRejectedValueOnce(
        new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "bot_limit" } }),
      ),
  });
  fireEvent.click(createButton());
  await flush(3);
  expect(screen.getByRole("alert").textContent).toBe("Your plan holds 5 bots.See plans");
  expect(createButton().disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(props.onPlans).toHaveBeenCalledOnce();

  fireEvent.click(createButton());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(props.onCreate).toHaveBeenCalledTimes(2);
});

test("any other failure asks to try again", async () => {
  renderNewBot({ onCreate: vi.fn(async (_bot: NewBot) => Promise.reject(new Error("x"))) });
  fireEvent.click(createButton());
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t create. Try again.");
  expect(createButton().disabled).toBe(false);
});

test("without a plan, Create opens the plans instead of saving anything", () => {
  const props = renderNewBot({ plan: null });
  fireEvent.input(nameField(), { target: { value: "Field notes" } });
  fireEvent.click(createButton());
  expect(props.onPlans).toHaveBeenCalledOnce();
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(nameField().value).toBe("Field notes");
});
