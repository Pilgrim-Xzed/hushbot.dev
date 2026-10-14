import type { AppAnswer, AppRequestBlock } from "@hush/contracts";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { AppRequestCard, createAppRequestState } from "./AppRequestCard";
import { flush, renderWithProps } from "./test-solid";

const request: AppRequestBlock = {
  kind: "app",
  id: "request-linkedin",
  appId: "linkedin",
  reason: "Review recent post performance for this campaign.",
};
function show(extra: Partial<Parameters<typeof AppRequestCard>[0]> = {}) {
  const onOpen = vi.fn(async () => true);
  const onRespond = vi.fn(async (_answer: AppAnswer, _nonce: string) => true);
  return {
    onOpen,
    onRespond,
    ...renderWithProps(AppRequestCard, {
      block: request,
      state: "open",
      onOpen,
      onRespond,
      ...extra,
    }),
  };
}

test("opens the exact requested app without claiming access or sending an answer", async () => {
  const { onOpen, onRespond } = show();
  expect(screen.getByRole("heading", { name: "LinkedIn" })).toBeTruthy();
  expect(screen.getByText(request.reason)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in" }).classList.contains("quiet")).toBe(false);
  expect(
    screen.getByRole("button", { name: "Already signed in" }).classList.contains("quiet"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await flush(3);
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onRespond).not.toHaveBeenCalled();
  expect(screen.getByText("Choose Done to check access.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" }).classList.contains("quiet")).toBe(false);
  expect(screen.getByRole("button", { name: "Open computer" }).classList.contains("quiet")).toBe(
    true,
  );
  expect(document.querySelector(".app-logo img")?.getAttribute("src")).toBe(
    "/assets/apps/linkedin.png",
  );
  expect(screen.queryByText("Connected")).toBeNull();
  expect(document.querySelector(".app-logo-monogram")).toBeNull();
});

test("only the owner's continue sends the request decision", async () => {
  const { onRespond } = show();
  fireEvent.click(screen.getByRole("button", { name: "Already signed in" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    { blockId: request.id, action: "continue" },
    expect.any(String),
  );
  expect(screen.getByText("Response sent")).toBeTruthy();
  expect(screen.queryByText("Connected")).toBeNull();
});

test("an unavailable computer still allows continuing without the app", async () => {
  const { onOpen, onRespond } = show({ computerAvailable: false });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" }).disabled).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Already signed in" }).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Continue without app" }));
  await flush(3);
  expect(onOpen).not.toHaveBeenCalled();
  expect(onRespond.mock.calls[0]?.[0]).toEqual({ blockId: request.id, action: "skip" });
});

test("opening failures are retryable and never expose the provider error", async () => {
  const onOpen = vi
    .fn(async () => true)
    .mockRejectedValueOnce(new Error("provider internal detail"));
  show({ onOpen });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await flush(3);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t open LinkedIn. Try again.");
  expect(screen.queryByText("provider internal detail")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await flush(3);
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an uncertain answer keeps its action and nonce after becoming historical", async () => {
  const onRespond = vi
    .fn(async (_answer: AppAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  const view = show({ onRespond });
  fireEvent.click(screen.getByRole("button", { name: "Already signed in" }));
  await flush(3);
  const attempt = structuredClone(onRespond.mock.calls[0]);
  view.setProps({ state: "passed" });
  expect(screen.queryByRole("button", { name: "Continue without app" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(attempt);
});

test("retained working state preserves an uncertain answer across a message remount", async () => {
  const working = createAppRequestState();
  const onRespond = vi
    .fn(async (_answer: AppAnswer, _nonce: string) => true)
    .mockRejectedValueOnce(new Error("Lost response"));
  const view = show({ working, onRespond });
  fireEvent.click(screen.getByRole("button", { name: "Continue without app" }));
  await flush(3);
  const attempt = structuredClone(onRespond.mock.calls[0]);
  view.unmount();
  render(() => (
    <AppRequestCard
      block={request}
      state="passed"
      working={working}
      onOpen={async () => true}
      onRespond={onRespond}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: "Retry response" }));
  await flush(3);
  expect(onRespond.mock.calls[1]).toEqual(attempt);
});

test.each(["continue", "skip"] as const)(
  "stored %s decisions are read-only and do not claim a connection",
  (action) => {
    show({ block: { ...request, response: { action } }, state: "answered" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      action === "continue" ? "Access check requested" : "Continuing without app",
    );
  },
);

test("historical unanswered and active-run cards cannot start a new decision", () => {
  const view = show({ disabled: true });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" }).disabled).toBe(true);
  view.setProps({ state: "passed", disabled: false });
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Earlier request")).toBeTruthy();
});

test("a reloaded private sign-in uses the durable hold and Done requests an access check", async () => {
  const { onOpen, onRespond } = show({
    signIn: {
      id: "private-hold",
      botId: "bot",
      appId: "linkedin",
      requestBlockId: request.id,
      startedAt: "2026-10-13T00:00:00.000Z",
    },
  });
  expect(screen.getByText("Private sign-in")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open computer" }));
  await flush(3);
  expect(onOpen).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await flush(3);
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(
    { blockId: request.id, action: "continue" },
    expect.any(String),
  );
  expect(screen.queryByText("Connected")).toBeNull();
});
