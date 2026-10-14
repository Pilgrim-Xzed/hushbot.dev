import { fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { setLanguagePreference } from "./lib/i18n";
import { renderWithProps } from "./test-solid";
import { WorkspaceRail } from "./WorkspaceRail";

afterEach(() => {
  setLanguagePreference("en");
  localStorage.clear();
});

function mount(overrides: Partial<Parameters<typeof WorkspaceRail>[0]> = {}) {
  const onArea = vi.fn();
  const onView = vi.fn();
  const view = renderWithProps(WorkspaceRail, {
    area: "bots",
    onHome: vi.fn(),
    onArea,
    onView,
    onAssistant: vi.fn(),
    ...overrides,
  });
  return {
    ...view,
    onArea,
    onView,
    rail: () => within(screen.getByRole("navigation", { name: "Workspace tools" })),
  };
}

test("the rail names its destinations in the chosen language, and the document declares it", () => {
  const { onArea } = mount();
  const rail = screen.getByRole("navigation", { name: "Workspace tools" });
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");

  setLanguagePreference("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(rail.getAttribute("aria-label")).toBe("工作区工具");
  expect(screen.getByRole("button", { name: "Hush 工作区助手" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "主页" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("button", { name: "团队" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "空间" })).toBeTruthy();
  const settings = screen.getByRole("button", { name: "设置" });
  expect(settings.title).toBe("设置");
  fireEvent.click(settings);
  expect(onArea).toHaveBeenCalledWith("settings");
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();

  setLanguagePreference("en");
  expect(document.documentElement.lang).toBe("en");
  expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
});

test("Schedule, Feed, Spaces and Mailbox sit after Teams and open their pages", () => {
  const { rail, onArea, onView } = mount({ view: "chat", feed: true });
  expect(
    rail()
      .getAllByRole("button")
      .map((tool) => tool.getAttribute("aria-label")),
  ).toEqual([
    "Hush workspace assistant",
    "Home",
    "Teams",
    "Schedule",
    "Feed",
    "Spaces",
    "Mailbox",
    "Settings",
  ]);
  for (const name of ["Schedule", "Feed", "Spaces", "Mailbox"]) {
    expect(rail().getByRole("button", { name }).title).toBe(name);
  }
  fireEvent.click(rail().getByRole("button", { name: "Schedule" }));
  fireEvent.click(rail().getByRole("button", { name: "Feed" }));
  expect(onView.mock.calls).toEqual([["schedule"], ["feed"]]);
  fireEvent.click(rail().getByRole("button", { name: "Spaces" }));
  fireEvent.click(rail().getByRole("button", { name: "Mailbox" }));
  expect(onArea.mock.calls).toEqual([["spaces"], ["mailbox"]]);
});

test("Feed appears only for a CMO", () => {
  const { rail, setProps } = mount({ view: "chat" });
  expect(rail().queryByRole("button", { name: "Feed" })).toBeNull();
  setProps({ feed: true });
  expect(rail().getByRole("button", { name: "Feed" })).toBeTruthy();
});

test("one destination is current at a time", () => {
  const { rail, setProps } = mount({ view: "feed", feed: true });
  const current = () =>
    rail()
      .getAllByRole("button")
      .filter((tool) => tool.getAttribute("aria-current") === "page")
      .map((tool) => tool.getAttribute("aria-label"));
  expect(current()).toEqual(["Feed"]);
  setProps({ view: "schedule" });
  expect(current()).toEqual(["Schedule"]);
  setProps({ view: "chat" });
  expect(current()).toEqual(["Home"]);
  setProps({ area: "spaces", view: "schedule" });
  expect(current()).toEqual(["Spaces"]);
  setProps({ area: "mailbox" });
  expect(current()).toEqual(["Mailbox"]);
});

test("Schedule and Feed wait on a selected bot", () => {
  const { rail } = mount({ feed: true });
  for (const name of ["Schedule", "Feed"]) {
    const tool = rail().getByRole<HTMLButtonElement>("button", { name });
    expect(tool.disabled).toBe(true);
    expect(tool.title).toBe("Select a bot first");
  }
  expect(rail().getByRole<HTMLButtonElement>("button", { name: "Spaces" }).disabled).toBe(false);
});
