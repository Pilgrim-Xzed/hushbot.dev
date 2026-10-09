import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { expect, test, vi } from "vitest";
import type { WorkspaceCommand } from "./CommandPalette";
import { CommandPalette } from "./CommandPalette";

function commands(): WorkspaceCommand[] {
  return [
    { id: "home", label: "Home", detail: "Workspace overview", onSelect: vi.fn() },
    {
      id: "scout",
      label: "Scout",
      detail: "Research and useful notes",
      keywords: "bot",
      onSelect: vi.fn(),
    },
    { id: "skills", label: "Skills", detail: "Manage capabilities", onSelect: vi.fn() },
  ];
}

function Harness(props: { items: WorkspaceCommand[] }) {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open search
      </button>
      <Show when={open()}>
        <CommandPalette commands={props.items} onClose={() => setOpen(false)} />
      </Show>
    </>
  );
}

test("search matches local descriptions and all query terms, then invokes the selected destination", () => {
  const items = commands();
  render(() => <CommandPalette commands={items} onClose={vi.fn()} />);
  const input = screen.getByRole("combobox");
  fireEvent.input(input, { target: { value: "BOT notes" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option").textContent).toContain("Scout");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(items[1]?.onSelect).toHaveBeenCalledOnce();
  expect(items[0]?.onSelect).not.toHaveBeenCalled();
  expect(items[2]?.onSelect).not.toHaveBeenCalled();
});

test("arrows wrap results while focus stays in the combobox", () => {
  const items = commands();
  render(() => <CommandPalette commands={items} onClose={vi.fn()} />);
  const input = screen.getByRole("combobox");
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowUp" });
  const selected = screen.getByRole("option", { selected: true });
  expect(selected.textContent).toContain("Skills");
  expect(input.getAttribute("aria-activedescendant")).toBe(selected.id);
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(screen.getByRole("option", { selected: true }).textContent).toContain("Home");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(items[1]?.onSelect).toHaveBeenCalledOnce();
});

test("Tab contains focus, Escape restores its trigger, and reopening clears the query", () => {
  render(() => <Harness items={commands()} />);
  const trigger = screen.getByRole("button", { name: "Open search" });
  trigger.focus();
  fireEvent.click(trigger);
  const input = screen.getByRole("combobox");
  const close = screen.getByRole("button", { name: "Close search" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(close);
  fireEvent.input(input, { target: { value: "Scout" } });
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
});

test("empty matches and IME composition cannot accidentally navigate", () => {
  const items = commands();
  const onClose = vi.fn();
  render(() => <CommandPalette commands={items} onClose={onClose} />);
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  fireEvent.input(input, { target: { value: "no matches here" } });
  expect(screen.getByRole("status").textContent).toContain("No matches");
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onClose).not.toHaveBeenCalled();
  for (const item of items) expect(item.onSelect).not.toHaveBeenCalled();
});
