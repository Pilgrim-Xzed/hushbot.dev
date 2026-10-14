import { fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import type { UpdateState } from "./lib/desktop";
import { setLanguagePreference } from "./lib/i18n";
import { renderWithProps } from "./test-solid";
import { WorkspaceBar } from "./WorkspaceBar";

function bar(update: UpdateState | null, onInstallUpdate = vi.fn()) {
  return renderWithProps(WorkspaceBar, {
    botName: "Archive",
    computerOpen: false,
    sidebarCollapsed: false,
    onToggleSidebar: vi.fn(),
    update,
    onInstallUpdate,
  });
}

const pill = () => document.querySelector<HTMLButtonElement>(".workspace-bar-update");

afterEach(() => {
  setLanguagePreference("en");
  localStorage.clear();
});

test("the update pill stays hidden until a version is ready", () => {
  const view = bar(null);
  expect(pill()).toBeNull();
  const quiet: UpdateState[] = [
    { status: "disabled" },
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

test("the bar reads in the chosen language, and the document declares it", () => {
  const view = bar({ status: "ready", version: "1.2.3" });
  expect(screen.getByRole("button", { name: "Previous bot" })).toBeTruthy();

  setLanguagePreference("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(screen.getByRole("button", { name: "重启以更新" })).toBe(pill());
  expect(screen.getByRole("button", { name: "上一个机器人" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "下一个机器人" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "隐藏侧栏" }).title).toBe("隐藏侧栏");
  // The computer opens from the bot's dp in the sidebar, never from the bar.
  expect(screen.queryByRole("button", { name: /电脑/ })).toBeNull();
  expect(screen.getByRole("navigation", { name: "工作区导航" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  view.setProps({ update: { status: "installing" } });
  expect(screen.getByRole("button", { name: "更新中…" })).toBe(pill());
  view.setProps({ botName: undefined, sidebarCollapsed: true, computerOpen: true });
  expect(screen.getByText("工作区")).toBeTruthy();
  expect(screen.getByRole("button", { name: "显示侧栏" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /电脑/ })).toBeNull();

  setLanguagePreference("en");
  expect(document.documentElement.lang).toBe("en");
  expect(screen.getByText("Workspace")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Updating…" })).toBe(pill());
});
