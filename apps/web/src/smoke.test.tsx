import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { EntranceArtwork } from "./AuthEntrance";
import type { UpdateState } from "./lib/desktop";
import type { UnlockOutcome } from "./screens/Login";
import { Login } from "./screens/Login";
import { Offline } from "./screens/Offline";
import { Reveal } from "./screens/Reveal";
import { Welcome } from "./screens/Welcome";
import { renderWithProps } from "./test-solid";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("welcome offers both paths", () => {
  render(() => (
    <Welcome
      onNewAccount={async () => {
        // Smoke test; never invoked.
      }}
      onHaveNumber={() => {
        // Smoke test; never invoked.
      }}
    />
  ));
  expect(screen.getByRole("button", { name: "New account" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "I have a number" })).toBeTruthy();
});

test("reveal shows a readonly number, the warning, and save and continue actions", () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  render(() => (
    <Reveal
      accountNumber="0123-4567-89AB-CDEF-GHJK-MNPQ"
      onContinue={async () => {
        // Smoke test; never invoked.
      }}
    />
  ));
  const input = screen.getByLabelText<HTMLInputElement>("Account number");
  expect(input.value).toBe("0123-4567-89AB-CDEF-GHJK-MNPQ");
  expect(input.readOnly).toBe(true);
  const warning = screen.getByText("Shown once. We can’t recover it for you.");
  expect(warning.closest("#key-warning")?.id).toBe(input.getAttribute("aria-describedby"));
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
});

test("the login input formats as you type", () => {
  render(() => <Login onUnlock={async () => "unlocked"} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");
  fireEvent.input(input, { target: { value: "8kfa2z9qm1c4x7e0rvw3thbn" } });
  expect(input.value).toBe("8KFA-2Z9Q-M1C4-X7E0-RVW3-THBN");
});

test("the login input drops a stripped character even when the formatted value is unchanged", () => {
  render(() => <Login onUnlock={async () => "unlocked"} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");
  fireEvent.input(input, { target: { value: "0123" } });
  expect(input.value).toBe("0123");
  // A character the formatter strips leaves the signal where it was: the field must still follow.
  fireEvent.input(input, { target: { value: "0123 " } });
  expect(input.value).toBe("0123");
});

test("login focuses and masks the account number while allowing explicit visibility changes", () => {
  const onUnlock = vi.fn(async () => "unlocked" as const);
  render(() => <Login onUnlock={onUnlock} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");

  expect(document.activeElement).toBe(input);
  expect(input.type).toBe("password");
  fireEvent.input(input, { target: { value: "0123456789abcdefghjkmnpq" } });
  const formattedValue = "0123-4567-89AB-CDEF-GHJK-MNPQ";
  expect(input.value).toBe(formattedValue);

  const show = screen.getByRole("button", { name: "Show account number" });
  expect(show.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(show);
  expect(input.type).toBe("text");
  expect(input.value).toBe(formattedValue);

  const hide = screen.getByRole("button", { name: "Hide account number" });
  expect(hide.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(hide);
  expect(input.type).toBe("password");
  expect(input.value).toBe(formattedValue);
  expect(screen.getByRole("button", { name: "Show account number" })).toBeTruthy();
  expect(onUnlock).not.toHaveBeenCalled();
});

test("login rejects incomplete submissions and enables a complete account number", () => {
  const onUnlock = vi.fn(async () => "unlocked" as const);
  render(() => <Login onUnlock={onUnlock} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");
  const unlock = screen.getByRole<HTMLButtonElement>("button", { name: "Unlock" });
  const form = input.form;
  if (!form) throw new Error("The account input must belong to a form.");

  expect(unlock.disabled).toBe(true);
  fireEvent.input(input, { target: { value: "01234567" } });
  fireEvent.submit(form);
  expect(unlock.disabled).toBe(true);
  expect(onUnlock).not.toHaveBeenCalled();

  fireEvent.input(input, { target: { value: "0123456789abcdefghjkmnpqr" } });
  expect(input.value).toBe("0123-4567-89AB-CDEF-GHJK-MNPQ");
  expect(unlock.disabled).toBe(false);
});

test.each(["unrecognized", "rejected"] as const)(
  "login recovers after an %s unlock and prevents duplicate requests",
  async (outcome) => {
    let finishUnlock = () => {};
    const pendingUnlock = new Promise<UnlockOutcome>((resolve, reject) => {
      finishUnlock = () => {
        if (outcome === "rejected") reject(new Error("Offline test failure"));
        else resolve("unrecognized");
      };
    });
    const onUnlock = vi.fn(() => pendingUnlock);
    render(() => <Login onUnlock={onUnlock} onBack={() => {}} />);
    const input = screen.getByLabelText<HTMLInputElement>("Account number");
    const unlock = screen.getByRole<HTMLButtonElement>("button", { name: "Unlock" });
    const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back" });
    const form = input.form;
    if (!form) throw new Error("The account input must belong to a form.");

    fireEvent.input(input, { target: { value: "0123456789abcdefghjkmnpq" } });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onUnlock).toHaveBeenCalledExactlyOnceWith("0123-4567-89AB-CDEF-GHJK-MNPQ");
    expect(unlock.disabled).toBe(true);
    expect(back.disabled).toBe(true);
    expect(input.readOnly).toBe(true);
    expect(form.getAttribute("aria-busy")).toBe("true");

    finishUnlock();

    expect((await screen.findByRole("alert")).textContent).toBe("Not recognized. Try again.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("login-error");
    expect(unlock.disabled).toBe(false);
    expect(back.disabled).toBe(false);
    expect(input.readOnly).toBe(false);
    expect(form.getAttribute("aria-busy")).toBe("false");

    fireEvent.input(input, { target: { value: "0123" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(unlock.disabled).toBe(true);
  },
);

test("login back action returns without submitting credentials", () => {
  const onBack = vi.fn();
  const onUnlock = vi.fn(async () => "unlocked" as const);
  render(() => <Login onUnlock={onUnlock} onBack={onBack} />);

  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  expect(onBack).toHaveBeenCalledOnce();
  expect(onUnlock).not.toHaveBeenCalled();
});

test("entrance artwork stays out of the tab order and the accessibility tree", () => {
  const { container } = render(() => <EntranceArtwork />);
  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("focusable")).toBe("false");
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
});

test("offline shows no update button outside the desktop", () => {
  render(() => <Offline onRetry={async () => {}} />);
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Try again"]);
});

test("offline drives the desktop updater from one quiet button", () => {
  const onCheckForUpdates = vi.fn();
  const onInstallUpdate = vi.fn();
  const { setProps } = renderWithProps(Offline, {
    onRetry: async () => {},
    update: { status: "idle" } as UpdateState | null,
    onCheckForUpdates,
    onInstallUpdate,
  });

  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  expect(onCheckForUpdates).toHaveBeenCalledOnce();
  expect(onInstallUpdate).not.toHaveBeenCalled();

  setProps({ update: { status: "checking" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking…" }).disabled).toBe(true);
  setProps({ update: { status: "downloading", percent: 40 } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking…" }).disabled).toBe(true);
  setProps({ update: { status: "error", code: "offline" } });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Check for updates" }).disabled,
  ).toBe(false);

  setProps({ update: { status: "ready", version: "1.2.3" } });
  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  expect(onInstallUpdate).toHaveBeenCalledOnce();
  expect(onCheckForUpdates).toHaveBeenCalledOnce();

  setProps({ update: { status: "disabled", reason: "development" } });
  expect(screen.queryByRole("button", { name: /update/ })).toBeNull();
  setProps({ update: { status: "disabled", reason: "location" } });
  expect(screen.queryByRole("button", { name: /update/ })).toBeNull();
  setProps({ update: null });
  expect(screen.queryByRole("button", { name: /update/ })).toBeNull();
});
