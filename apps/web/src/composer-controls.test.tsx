import type { ModelOption } from "@hush/contracts";
import { fireEvent, screen } from "@solidjs/testing-library";
import type { ComponentProps } from "solid-js";
import { expect, test } from "vitest";
import { ComposerControls } from "./ComposerControls";
import type { ComposerSettings } from "./lib/composer-settings";
import { renderWithProps } from "./test-solid";

type ControlsProps = ComponentProps<typeof ComposerControls>;

const MODELS: readonly ModelOption[] = [
  { id: "test/default-model", name: "Default Model", contextWindow: 200_000 },
  { id: "test/other-model", name: "Other Model", contextWindow: 100_000 },
];

/** Controls whose parent applies each change, as Home's settings store does. */
function setup(overrides: Partial<ControlsProps> = {}) {
  const changes: Partial<ComposerSettings>[] = [];
  let settings: ComposerSettings = overrides.settings ?? { effort: "medium", autoApprove: false };
  const view = renderWithProps(ComposerControls, {
    settings,
    models: MODELS,
    ...overrides,
    onChange: (patch) => {
      changes.push(patch);
      settings = { ...settings, ...patch };
      view.setProps({ settings });
    },
  });
  return { ...view, changes };
}

function checked(menu: HTMLElement): string[] {
  return Array.from(menu.querySelectorAll("[role=menuitemradio]")).map(
    (item) =>
      `${item.querySelector("span > span")?.textContent}:${item.getAttribute("aria-checked")}`,
  );
}

test("approval opens on its current choice, moves with arrows and restores focus on Escape", () => {
  setup();
  const trigger = screen.getByRole("button", { name: "Approval: Ask first" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(trigger);
  const menu = screen.getByRole("menu", { name: "Approval" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
  expect(checked(menu)).toEqual(["Ask first:true", "Auto approve:false"]);
  const items = screen.getAllByRole("menuitemradio");
  expect(document.activeElement).toBe(items[0]);
  expect(items[1]?.getAttribute("aria-describedby")).toBeTruthy();
  expect(
    document.getElementById(items[1]?.getAttribute("aria-describedby") ?? "")?.textContent,
  ).toBe("Decides reviews and questions. Still asks to sign in, publish, send or pay.");

  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "End" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("choosing Auto approve sets it, closes the menu and checks it next time", () => {
  const { changes } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Approval: Ask first" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Auto approve" }));

  expect(changes).toEqual([{ autoApprove: true }]);
  expect(screen.queryByRole("menu")).toBeNull();
  const trigger = screen.getByRole("button", { name: "Approval: Auto approve" });
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const menu = screen.getByRole("menu", { name: "Approval" });
  expect(checked(menu)).toEqual(["Ask first:false", "Auto approve:true"]);
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Auto approve" }));
  // Choosing the current choice again changes nothing.
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Auto approve" }));
  expect(changes).toEqual([{ autoApprove: true }]);
});

test("effort opens on its last choice with ArrowUp, and Tab closes it", () => {
  const { changes } = setup();
  const trigger = screen.getByRole("button", { name: "Effort: Medium" });
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  const menu = screen.getByRole("menu", { name: "Effort" });
  expect(checked(menu)).toEqual(["Low:false", "Medium:true", "High:false"]);
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "High" }));
  fireEvent.keyDown(menu, { key: "Tab" });
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.click(trigger);
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Medium" }));
  fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Low" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Low" }));
  expect(changes).toEqual([{ effort: "low" }]);
  expect(screen.getByRole("button", { name: "Effort: Low" })).toBeTruthy();
});

test("a press outside an open menu closes it", () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Effort: Medium" }));
  expect(screen.getByRole("menu", { name: "Effort" })).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("the model menu lists the server's models and falls back from a retired pick", () => {
  const { changes } = setup({
    settings: { model: "test/retired-model", effort: "medium", autoApprove: false },
  });
  const trigger = screen.getByRole("button", { name: "Model: Default Model" });
  fireEvent.click(trigger);
  expect(checked(screen.getByRole("menu", { name: "Model" }))).toEqual([
    "Default Model:true",
    "Other Model:false",
  ]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Other Model" }));
  expect(changes).toEqual([{ model: "test/other-model" }]);
  expect(screen.getByRole("button", { name: "Model: Other Model" })).toBeTruthy();
});

test("one model is a plain label, and none leaves the picker out", () => {
  const { setProps } = setup({ models: MODELS.slice(0, 1) });
  expect(screen.queryByRole("button", { name: /^Model:/ })).toBeNull();
  expect(screen.getByText("Default Model").closest(".composer-model")?.textContent).toBe(
    "Model: Default Model",
  );

  setProps({ models: [] });
  expect(screen.queryByText("Default Model")).toBeNull();
  expect(screen.getByRole("button", { name: "Approval: Ask first" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Effort: Medium" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Context use unknown" })).toBeTruthy();
});

test("the ring shows the selected model's share of context in use", () => {
  const { setProps } = setup({ contextTokens: 24_000 });
  const ring = screen.getByRole("img", { name: "12% of context used" });
  expect(ring.getAttribute("title")).toBe("12% of context used");
  expect(ring.querySelector(".composer-context-used")?.getAttribute("stroke-dasharray")).toBe(
    "12 100",
  );
  expect(ring.dataset.level).toBeUndefined();

  // The same conversation fills a smaller window more.
  setProps({ settings: { model: "test/other-model", effort: "medium", autoApprove: false } });
  expect(screen.getByRole("img", { name: "24% of context used" })).toBeTruthy();

  setProps({ contextTokens: 90_000 });
  expect(screen.getByRole("img", { name: "90% of context used" }).dataset.level).toBe("high");
  setProps({ contextTokens: 120_000 });
  expect(screen.getByRole("img", { name: "100% of context used" }).dataset.level).toBe("full");

  setProps({ contextTokens: undefined });
  const unknown = screen.getByRole("img", { name: "Context use unknown" });
  expect(unknown.querySelector(".composer-context-used")).toBeNull();
  expect(unknown.querySelector(".composer-context-track")).toBeTruthy();
});

test("an unknown context window leaves the ring empty", () => {
  setup({
    contextTokens: 24_000,
    models: [{ id: "test/default-model", name: "Default Model", contextWindow: null }],
  });
  expect(screen.getByRole("img", { name: "Context use unknown" })).toBeTruthy();
});
