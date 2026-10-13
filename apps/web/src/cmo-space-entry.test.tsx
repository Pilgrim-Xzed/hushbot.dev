import type { Bot } from "@hush/contracts";
import { fireEvent, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import type { CmoSpaceEntryProps } from "./CmoSpaceEntry";
import { CmoSetupBar, CmoSpaceEntry } from "./CmoSpaceEntry";
import { flush, renderWithProps } from "./test-solid";

const CMO: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "test-marketing-space",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const PENDING: Bot = { ...CMO, templateSetup: "pending", templateSpaceId: undefined };

test("a ready CMO opens only its own marketing space", () => {
  const onOpen = vi.fn();
  renderWithProps<CmoSpaceEntryProps>(CmoSpaceEntry, { bot: CMO, onOpen, onRetry: vi.fn() });
  const entry = screen.getByRole("button", { name: "Open marketing space" });
  expect(entry.textContent).toContain("Brief · Campaign · Results");
  fireEvent.click(entry);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(CMO.templateSpaceId);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test.each([
  ["pending", PENDING],
  ["missing its space", { ...CMO, templateSpaceId: undefined }],
])("a CMO %s offers Retry instead of a space", (_, bot) => {
  renderWithProps<CmoSpaceEntryProps>(CmoSpaceEntry, { bot, onOpen: vi.fn(), onRetry: vi.fn() });
  expect(screen.getByText("Setup incomplete")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open marketing space" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Retry sends one request and shows the space only once setup completes", async () => {
  let resolve!: (bot: Bot) => void;
  const onRetry = vi.fn(
    () =>
      new Promise<Bot>((done) => {
        resolve = done;
      }),
  );
  const view = renderWithProps<CmoSpaceEntryProps>(CmoSpaceEntry, {
    bot: PENDING,
    onOpen: vi.fn(),
    onRetry,
  });
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  const saving = screen.getByRole<HTMLButtonElement>("button", { name: "Setting up…" });
  expect(saving.disabled).toBe(true);
  fireEvent.click(saving);
  expect(onRetry).toHaveBeenCalledExactlyOnceWith(CMO.id);

  resolve(CMO);
  view.setProps({ bot: CMO });
  await flush(3);
  const open = screen.getByRole("button", { name: "Open marketing space" });
  // Retry left with its row; focus moves to the row that replaced it.
  expect(document.activeElement).toBe(open);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed or still-pending retry says so and stays retryable", async () => {
  const onRetry = vi.fn(async () => PENDING).mockRejectedValueOnce(new Error("Unavailable"));
  renderWithProps<CmoSpaceEntryProps>(CmoSpaceEntry, { bot: PENDING, onOpen: vi.fn(), onRetry });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    // Browsers drop focus from a button once it is disabled; jsdom does not.
    retry.blur();
    await flush(3);
    expect(document.activeElement).toBe(retry);
    expect(screen.getByRole("alert").textContent).toBe("Couldn’t finish setup.");
    expect(screen.queryByText("Setup incomplete")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open marketing space" })).toBeNull();
  }
  expect(onRetry).toHaveBeenCalledTimes(2);
});

test("an unfinished setup rides on the composer, retries once, and says when it fails", async () => {
  let finish!: (bot: Bot) => void;
  const onRetry = vi
    .fn(
      () =>
        new Promise<Bot>((done) => {
          finish = done;
        }),
    )
    .mockRejectedValueOnce(new Error("Spaces cap"));
  renderWithProps(CmoSetupBar, { bot: PENDING, onRetry });
  const bar = screen.getByRole("region", { name: "Marketing setup" });
  expect(bar.textContent).toContain("Setup incomplete");

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush(3);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t finish setup.");

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const busy = screen.getByRole<HTMLButtonElement>("button", { name: "Setting up…" });
  expect(busy.disabled).toBe(true);
  fireEvent.click(busy);
  finish(CMO);
  await flush(3);
  expect(onRetry).toHaveBeenCalledTimes(2);
  expect(onRetry).toHaveBeenLastCalledWith(PENDING.id);
  expect(screen.queryByRole("alert")).toBeNull();
});
