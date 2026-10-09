import { fireEvent, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import type { UpdateState } from "./lib/desktop";
import { renderWithProps } from "./test-solid";
import { WorkspaceBar } from "./WorkspaceBar";

function bar(update: UpdateState | null, onInstallUpdate = vi.fn()) {
  return renderWithProps(WorkspaceBar, {
    botName: "Archive",
    computerOpen: false,
    sidebarCollapsed: false,
    onToggleSidebar: vi.fn(),
    onShowComputer: vi.fn(),
    onCloseComputer: vi.fn(),
    update,
    onInstallUpdate,
  });
}

const pill = () => document.querySelector<HTMLButtonElement>(".workspace-bar-update");

test("the update pill stays hidden until a version is ready", () => {
  const view = bar(null);
  expect(pill()).toBeNull();
  const quiet: UpdateState[] = [
    { status: "disabled", reason: "development" },
    { status: "disabled", reason: "location" },
    { status: "idle" },
    { status: "checking" },
    { status: "up-to-date" },
    { status: "downloading", percent: 40 },
    { status: "error", code: "offline" },
  ];
  for (const update of quiet) {
    view.setProps({ update });
    expect(pill()).toBeNull();
  }
});

test("a ready update offers a restart that installs it", () => {
  const onInstallUpdate = vi.fn();
  bar({ status: "ready", version: "1.2.3" }, onInstallUpdate);
  const button = screen.getByRole("button", { name: "Restart to update" });
  expect(button).toBe(pill());
  expect(button.getAttribute("data-state")).toBe("ready");
  expect(button.title).toBe("1.2.3");
  expect(button.hasAttribute("disabled")).toBe(false);
  fireEvent.click(button);
  expect(onInstallUpdate).toHaveBeenCalledOnce();
});

test("an installing update shows a disabled Updating pill, then leaves", () => {
  const onInstallUpdate = vi.fn();
  const view = bar({ status: "ready", version: "1.2.3" }, onInstallUpdate);
  view.setProps({ update: { status: "installing" } });
  const button = screen.getByRole("button", { name: "Updating…" });
  expect(button).toBe(pill());
  expect(button.getAttribute("data-state")).toBe("installing");
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(button);
  expect(onInstallUpdate).not.toHaveBeenCalled();
  view.setProps({ update: { status: "idle" } });
  expect(pill()).toBeNull();
});
