import { fireEvent, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { BotViewTabs } from "./BotViewTabs";
import { renderWithProps } from "./test-solid";

function mount(overrides: Partial<Parameters<typeof BotViewTabs>[0]> = {}) {
  const onView = vi.fn();
  const view = renderWithProps(BotViewTabs, {
    view: "chat",
    counts: { schedules: 2, skills: null },
    botName: "CMO",
    onView,
    onSpaces: vi.fn(),
    ...overrides,
  });
  return {
    ...view,
    onView,
    tabs: () => within(screen.getByRole("navigation", { name: "Bot views" })),
  };
}

test("Feed appears only for a CMO, between Schedule and Spaces, and opens the feed view", () => {
  const { onView, tabs, setProps } = mount();
  expect(tabs().queryByRole("button", { name: "Feed" })).toBeNull();
  setProps({ feed: true });
  expect(
    tabs()
      .getAllByRole("button")
      .map((tab) => tab.textContent),
  ).toEqual(["Schedule 2", "Feed", "Spaces"]);
  fireEvent.click(tabs().getByRole("button", { name: "Feed" }));
  expect(onView).toHaveBeenCalledExactlyOnceWith("feed");
  setProps({ view: "feed" });
  expect(tabs().getByRole("button", { name: "Feed" }).getAttribute("aria-current")).toBe("page");
  expect(
    tabs().getByRole("button", { name: "Schedule 2" }).getAttribute("aria-current"),
  ).toBeNull();
});

test("Feed waits on a selected bot like Schedule does", () => {
  const { tabs } = mount({ feed: true, disabled: true, botName: undefined });
  const feed = tabs().getByRole<HTMLButtonElement>("button", { name: "Feed" });
  expect(feed.disabled).toBe(true);
  expect(feed.title).toBe("Select a bot first");
});
