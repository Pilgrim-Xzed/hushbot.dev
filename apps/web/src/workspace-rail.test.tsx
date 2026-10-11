import { fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { setLanguagePreference } from "./lib/i18n";
import { renderWithProps } from "./test-solid";
import { WorkspaceRail } from "./WorkspaceRail";

afterEach(() => {
  setLanguagePreference("en");
  localStorage.clear();
});

test("the rail names its destinations in the chosen language, and the document declares it", () => {
  const onArea = vi.fn();
  renderWithProps(WorkspaceRail, {
    area: "bots",
    onHome: vi.fn(),
    onArea,
    onAssistant: vi.fn(),
  });
  const rail = screen.getByRole("navigation", { name: "Workspace tools" });
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");

  setLanguagePreference("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(rail.getAttribute("aria-label")).toBe("工作区工具");
  expect(screen.getByRole("button", { name: "Hush 工作区助手" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "主页" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("button", { name: "团队" })).toBeTruthy();
  const settings = screen.getByRole("button", { name: "设置" });
  expect(settings.title).toBe("设置");
  fireEvent.click(settings);
  expect(onArea).toHaveBeenCalledWith("settings");
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();

  setLanguagePreference("en");
  expect(document.documentElement.lang).toBe("en");
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
});
