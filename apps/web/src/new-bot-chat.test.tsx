import { findPlan } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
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

const nameField = () => screen.getByLabelText<HTMLInputElement>("Bot name");
const createButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Create" });
const typeQuestion = () => screen.getByRole("radiogroup", { name: "What kind of bot?" });
const typeRow = (name: string) => within(typeQuestion()).getByRole("radio", { name });
const typeRows = () => within(typeQuestion()).getAllByRole("radio");
const typeCard = () => document.querySelector<HTMLElement>(".new-bot-type .question-card");

test("a new bot starts with a type choice, a labeled name and its appearance options", () => {
  renderNewBot();
  expect(document.activeElement).toBe(nameField());
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  expect(createButton().disabled).toBe(false);
  // No conversation yet: no greeting, starters or composer.
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.queryByRole("region", { name: "Conversation starters" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: /^Message / })).toBeNull();
  expect(screen.getAllByRole("textbox")).toEqual([nameField()]);
  expect(typeRows().map((row) => row.textContent)).toEqual([
    "1Run my marketingPlans campaigns, publishes, and follows up with your community",
    "2Help with anythingResearch, documents, inbox and calendar",
  ]);
  expect(typeRows().every((row) => row.getAttribute("aria-checked") === "false")).toBe(true);
  expect(screen.queryByText("Suggested")).toBeNull();
  expect(typeQuestion().closest("form")).toBe(nameField().form);
  expect(
    typeQuestion().compareDocumentPosition(nameField()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(typeCard()?.hasAttribute("data-entering")).toBe(true);
  expect(document.querySelector(".question-own")).toBeNull();
  expect(document.querySelector(".chat-wallpaper, .chat-mascot")).toBeNull();

  fireEvent.input(nameField(), { target: { value: "  Field notes " } });
  expect(screen.getByRole("heading", { name: "Field notes" })).toBeTruthy();
});

test("a pick stays on this screen: the card folds and nothing is created", async () => {
  const props = renderNewBot();
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  const website = screen.queryByRole("textbox", { name: "Product website" });
  if (website) fireEvent.input(website, { target: { value: "example.com" } });
  await flush(2);
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(typeCard()?.dataset.state).toBe("answered");
  expect(typeRows().map((row) => row.textContent)).toEqual([
    "1Run my marketingPlans campaigns, publishes, and follows up with your community",
  ]);
  const kept = typeRow("Run my marketing");
  expect(kept.getAttribute("aria-checked")).toBe("true");
  expect(kept.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(true);
  // The kept row stays live: it is the way back to the choice.
  expect(kept.getAttribute("aria-disabled")).toBeNull();
  expect(kept.tabIndex).toBe(0);
  expect(nameField().placeholder).toBe("CMO");
  expect(createButton().disabled).toBe(false);
});

test("a digit picks a row from the question and never creates", async () => {
  const props = renderNewBot();
  fireEvent.keyDown(typeRow("Run my marketing"), { key: "2" });
  await flush(2);
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(typeRow("Help with anything").getAttribute("aria-checked")).toBe("true");
  expect(nameField().placeholder).toBe("Name your bot");
  fireEvent.click(createButton());
  await flush(2);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({ name: "Hush", character: "hush" });
});

test("picked from the keyboard, focus stays on the kept row, and Tab leads on to Create", async () => {
  const props = renderNewBot();
  const row = typeRow("Run my marketing");
  row.focus();
  fireEvent.keyDown(row, { key: "Enter" });
  await flush(2);
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(typeCard()?.dataset.state).toBe("answered");
  expect(document.activeElement).toBe(typeRow("Run my marketing"));
  // The kept row is the card's one stop on the way to Create.
  const stops = [...document.querySelectorAll<HTMLElement>(".new-bot-type [tabindex='0']")];
  expect(stops).toEqual([typeRow("Run my marketing")]);
});

test("Create saves the latched template under its default name, with a stable retry key", async () => {
  const props = renderNewBot({
    onCreate: vi.fn(async (_bot: NewBot) => {}).mockRejectedValueOnce(new Error("Lost response")),
  });
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  await flush(2);
  fireEvent.click(createButton());
  await flush(3);
  const attempted = vi.mocked(props.onCreate).mock.calls[0]?.[0];
  expect(attempted).toEqual({
    name: "CMO",
    character: "hush",
    templateId: "cmo",
    clientNonce: expect.any(String),
    cmoSetup: { product: "https://example.com/", source: "website", mode: "review" },
  });
  // Frozen with the uncertain save, the choice holds: its kept row is no way back for now.
  expect(nameField().disabled).toBe(true);
  expect(
    [...document.querySelectorAll<HTMLInputElement>("input[name='new-bot-look']")].every(
      (radio) => radio.disabled,
    ),
  ).toBe(true);
  expect(typeRow("Run my marketing").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  expect(typeCard()?.dataset.state).toBe("answered");
  fireEvent.click(createButton());
  await flush(3);
  expect(props.onCreate).toHaveBeenNthCalledWith(2, attempted);
  expect(nameField().disabled).toBe(false);
});

test("the kept row reopens the choice, by click or keyboard, and the last pick is what Create saves", async () => {
  const props = renderNewBot();
  fireEvent.input(nameField(), { target: { value: "Morrow marketing" } });
  fireEvent.click(screen.getByRole("radio", { name: "Lens" }));
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  await flush(2);
  expect(screen.queryByRole("radio", { name: "Help with anything" })).toBeNull();

  fireEvent.keyDown(typeRow("Run my marketing"), { key: "Enter" });
  expect(typeCard()?.dataset.state).toBe("open");
  expect(typeRows()).toHaveLength(2);
  expect(typeRows().every((row) => row.getAttribute("aria-checked") === "false")).toBe(true);
  // Opened again, the card sits still rather than rising in a second time.
  expect(typeCard()?.hasAttribute("data-entering")).toBe(false);

  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  await flush(2);
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  expect(typeRows()).toHaveLength(2);
  fireEvent.click(typeRow("Help with anything"));
  await flush(2);
  expect(nameField().placeholder).toBe("Name your bot");
  fireEvent.click(createButton());
  await flush(2);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({
    name: "Morrow marketing",
    character: "lens",
  });
});

test("a plan refusal unlocks the choice because nothing was created", async () => {
  renderNewBot({
    onCreate: vi.fn(async (_bot: NewBot) =>
      Promise.reject(
        new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "bot_limit" } }),
      ),
    ),
  });
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  await flush(2);
  fireEvent.click(createButton());
  await flush(3);
  expect(nameField().disabled).toBe(false);
  expect(typeRow("Run my marketing").getAttribute("aria-disabled")).toBeNull();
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

test("all four looks are visible native radio choices and selecting one updates the saved identity", async () => {
  const props = renderNewBot();
  const who = () => document.querySelector(".new-bot-who")?.textContent;
  const figure = () => document.querySelector(".new-bot-avatar")?.getAttribute("src");
  const looks = screen.getByRole("group", { name: "Look" });
  const options = within(looks).getAllByRole<HTMLInputElement>("radio");
  expect(options.map((radio) => radio.labels?.[0]?.textContent)).toEqual([
    "Hush",
    "Lens",
    "Scout",
    "Patch",
  ]);
  expect(options.every((radio) => radio.type === "radio" && !radio.disabled)).toBe(true);
  expect([...looks.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
    "/assets/bots/hush-confidential.png",
    "/assets/bots/lens-confidential.png",
    "/assets/bots/scout-confidential.png",
    "/assets/bots/patch-confidential.png",
  ]);
  expect(who()).toBe("Hush · Calm and discreet");

  fireEvent.click(within(looks).getByRole("radio", { name: "Lens" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Lens" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(false);
  expect(who()).toBe("Lens · Analytical and precise");
  expect(figure()).toBe("/assets/bots/lens-confidential.png");

  fireEvent.click(within(looks).getByRole("radio", { name: "Patch" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Patch" }).checked).toBe(true);
  expect(who()).toBe("Patch · Hands-on and practical");
  expect(props.onCreate).not.toHaveBeenCalled();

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

test("Enter in the name field creates with the latched template, once", async () => {
  const props = renderNewBot();
  fireEvent.click(typeRow("Run my marketing"));
  if (screen.queryByRole("textbox", { name: "Product website" }))
    fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
      target: { value: "example.com" },
    });
  await flush(2);
  fireEvent.submit(nameField().form as HTMLFormElement);
  fireEvent.submit(nameField().form as HTMLFormElement);
  await flush(2);
  expect(props.onCreate).toHaveBeenCalledExactlyOnceWith({
    name: "CMO",
    character: "hush",
    templateId: "cmo",
    clientNonce: expect.any(String),
    cmoSetup: { product: "https://example.com/", source: "website", mode: "review" },
  });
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

test("CMO activation validates the product before creation and keeps appearance secondary", async () => {
  const props = renderNewBot();
  fireEvent.click(typeRow("Run my marketing"));
  await flush(2);
  expect(screen.queryByRole("textbox", { name: "Bot name" })).toBeNull();
  fireEvent.click(createButton());
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("public website");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Product website" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Product website" }), {
    target: { value: "https://localhost/" },
  });
  fireEvent.click(createButton());
  expect(props.onCreate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "I'll describe it instead" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Product description" }), {
    target: { value: "A shared launch checklist for small teams." },
  });
  fireEvent.click(screen.getByRole("radio", { name: /^Autopilot/ }));
  fireEvent.click(createButton());
  await flush(3);
  expect(props.onCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      cmoSetup: {
        product: "A shared launch checklist for small teams.",
        source: "description",
        mode: "autopilot",
      },
    }),
  );
});
