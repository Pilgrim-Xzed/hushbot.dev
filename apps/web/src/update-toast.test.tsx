import { fireEvent, screen, within } from "@solidjs/testing-library";
import { beforeEach, expect, test, vi } from "vitest";
import type { UpdateState } from "./lib/desktop";
import { renderWithProps } from "./test-solid";
import { markUpdateSeen, seenUpdateVersion, UPDATE_SEEN_KEY, UpdateToast } from "./UpdateToast";
import toastStyles from "./update-toast.css?raw";

type Props = { update: UpdateState | null; onInstall: () => void };

const READY: UpdateState = { status: "ready", version: "0.4.0" };

beforeEach(() => {
  localStorage.clear();
});

function renderToast(update: UpdateState | null = null) {
  const onInstall = vi.fn();
  const view = renderWithProps<Props>(UpdateToast, { update, onInstall });
  return { ...view, onInstall };
}

const dialog = () => screen.queryByRole("dialog", { name: "Update ready" });

test("asks once per downloaded version: Later remembers, and the same version never asks again", () => {
  const { setProps, onInstall } = renderToast();
  expect(dialog()).toBeNull();
  setProps({ update: { status: "downloading", percent: 40 } });
  expect(dialog()).toBeNull();

  setProps({ update: READY });
  const toast = dialog();
  expect(toast).toBeTruthy();
  expect(within(toast!).getByText("Hush bot v0.4.0").tagName).toBe("STRONG");
  expect(within(toast!).getByText("Update ready")).toBeTruthy();
  // The mascot still is decoration: it carries the asset and no name.
  const still = toast!.querySelector("img");
  expect(still?.getAttribute("src")).toBe("/assets/hush.png");
  expect(still?.getAttribute("alt")).toBe("");

  fireEvent.click(within(toast!).getByRole("button", { name: "Later" }));
  expect(dialog()).toBeNull();
  expect(onInstall).not.toHaveBeenCalled();
  expect(localStorage.getItem(UPDATE_SEEN_KEY)).toBe("0.4.0");
  expect(seenUpdateVersion()).toBe("0.4.0");

  // The same version, reported again, stays quiet.
  setProps({ update: { status: "installing" } });
  setProps({ update: READY });
  expect(dialog()).toBeNull();
});

test("Restart installs and marks the version seen", () => {
  const { onInstall } = renderToast(READY);
  fireEvent.click(within(dialog()!).getByRole("button", { name: "Restart" }));
  expect(onInstall).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(seenUpdateVersion()).toBe("0.4.0");
});

test("a version answered on an earlier launch never asks again, but a newer one does", () => {
  markUpdateSeen("0.4.0");
  const { setProps } = renderToast(READY);
  expect(dialog()).toBeNull();
  setProps({ update: { status: "ready", version: "0.5.0" } });
  expect(within(dialog()!).getByText("Hush bot v0.5.0")).toBeTruthy();
});

test("lists the update's notes, three at most, in order", () => {
  renderToast({
    status: "ready",
    version: "0.4.0",
    notes: ["Settings is redesigned.", "Rules for your bots.", "Chinese.", "Time zone.", "Toast."],
  });
  const items = within(dialog()!)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
  expect(items).toEqual(["Settings is redesigned.", "Rules for your bots.", "Chinese."]);
});

test("an update without notes shows no list", () => {
  renderToast(READY);
  expect(within(dialog()!).queryByRole("list")).toBeNull();
  expect(
    within(dialog()!)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Later", "Restart"]);
});

test("the entrance is motion, kept out of reduced motion", () => {
  const motion = toastStyles.slice(
    toastStyles.indexOf("@media (prefers-reduced-motion: no-preference)"),
  );
  expect(motion).toMatch(/\.update-toast \{\s+animation: update-toast-in var\(--motion-enter\)/);
  expect(toastStyles.slice(0, toastStyles.indexOf("@media"))).not.toContain("animation:");
  expect(toastStyles).toMatch(
    /@keyframes update-toast-in \{\s+from \{\s+opacity: 0;\s+translate: 0 12px;/,
  );
  // It stays out of the desktop's drag region, so its buttons take the click.
  expect(toastStyles).toContain(".is-desktop .update-toast {\n  -webkit-app-region: no-drag;");
});
