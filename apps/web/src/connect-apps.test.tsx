import type { Bot } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { expect, test, vi } from "vitest";
import { ConnectApps, ConnectAppsButton } from "./ConnectApps";

const bots: Bot[] = [
  {
    id: "bot-one",
    name: "Archive",
    character: "hush",
    description: "",
    computerType: "cloud",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "bot-two",
    name: "Scout",
    character: "hush",
    description: "",
    computerType: "container",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

test("catalog searches locally and connects the chosen app on the chosen bot", () => {
  const onConnect = vi.fn();
  render(() => (
    <ConnectApps
      bots={bots}
      selectedBotId="bot-two"
      onConnect={onConnect}
      onCreateBot={vi.fn()}
      onClose={vi.fn()}
    />
  ));
  const search = screen.getByRole("searchbox", { name: "Search apps" });
  expect(document.activeElement).toBe(search);
  expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("bot-two");
  expect(screen.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.input(search, { target: { value: "gmail" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "bot-one" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
  expect(onConnect).toHaveBeenCalledExactlyOnceWith("bot-one", "gmail");
  expect(screen.queryByText("Connected")).toBeNull();
});

test("an empty catalog search explains the result without losing the bot selection", () => {
  render(() => (
    <ConnectApps bots={bots} onConnect={vi.fn()} onCreateBot={vi.fn()} onClose={vi.fn()} />
  ));
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "not an app" } });
  expect(screen.getByRole("status").textContent).toBe("No apps found.");
  expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("bot-one");
});

test("no bots offers creation instead of pretending an app can connect", () => {
  const create = vi.fn();
  render(() => (
    <ConnectApps bots={[]} onConnect={vi.fn()} onCreateBot={create} onClose={vi.fn()} />
  ));
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  expect(create).toHaveBeenCalledOnce();
});

function Harness() {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <ConnectAppsButton onClick={() => setOpen(true)} />
      <Show when={open()}>
        <ConnectApps
          bots={bots}
          onConnect={vi.fn()}
          onCreateBot={vi.fn()}
          onClose={() => setOpen(false)}
        />
      </Show>
    </>
  );
}

test("the dialog contains keyboard focus and Escape restores its footer trigger", () => {
  render(() => <Harness />);
  const trigger = screen.getByRole("button", { name: "Connect apps" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Connect apps" });
  const close = within(dialog).getByRole("button", { name: "Close apps" });
  const last = within(dialog).getByRole("button", { name: "Connect GitHub" });
  close.focus();
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
