import { fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { setLanguagePreference } from "./lib/i18n";
import { renderWithProps } from "./test-solid";
import { WhatsNewDialog } from "./WhatsNewDialog";

afterEach(() => {
  setLanguagePreference("en");
  localStorage.clear();
});

test("the notes read in the chosen language, and Done still closes them", () => {
  const onClose = vi.fn();
  renderWithProps(WhatsNewDialog, {
    notes: { version: "0.2.0", items: ["Faster boots", "Fewer words"] },
    onClose,
  });
  expect(screen.getByRole("dialog", { name: "What’s new" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();

  setLanguagePreference("zh");
  expect(document.documentElement.lang).toBe("zh-CN");
  const dialog = screen.getByRole("dialog", { name: "更新内容" });
  expect(dialog.textContent).toContain("v0.2.0");
  expect(screen.queryByRole("dialog", { name: "What’s new" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(onClose).toHaveBeenCalledOnce();
});
