import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Reveal } from "./screens/Reveal";

const FAKE_ACCOUNT_NUMBER = "0123-4567-89AB-CDEF-GHJK-MNPQ";
const FAKE_BLOB_URL = "blob:hush-test";
const writeText = vi.fn<(text: string) => Promise<void>>();
const createObjectURL = vi.fn<(file: Blob) => string>();
const revokeObjectURL = vi.fn<(url: string) => void>();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.resetAllMocks();
  writeText.mockResolvedValue(undefined);
  createObjectURL.mockReturnValue(FAKE_BLOB_URL);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("generation keeps the readonly field empty and blocks actions until the reveal completes", () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  const onContinue = vi.fn(async () => {});
  const { rerender } = render(<Reveal onContinue={onContinue} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");

  expect(input.readOnly).toBe(true);
  expect(input.value).toBe("");
  expect(screen.getByText("Generating…")).toBeTruthy();
  for (const name of ["Copy", "Download", "Continue"]) {
    const button = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(writeText).not.toHaveBeenCalled();
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(onContinue).not.toHaveBeenCalled();

  rerender(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={onContinue} />);

  expect(input.value).toBe("");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Copy" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Download" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);

  act(() => {
    vi.runAllTimers();
  });

  expect(input.value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(screen.getByText("Ready")).toBeTruthy();
  expect(document.activeElement).toBe(input);
  for (const name of ["Copy", "Download", "Continue"]) {
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
  }
  expect(writeText).not.toHaveBeenCalled();
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(onContinue).not.toHaveBeenCalled();
});

test("reduced motion reveals immediately and Copy exports exactly the account number", async () => {
  render(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={async () => {}} />);
  const input = screen.getByLabelText<HTMLInputElement>("Account number");

  expect(input.value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(screen.getByText("Ready")).toBeTruthy();
  expect(writeText).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Copy" }));

  expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(FAKE_ACCOUNT_NUMBER);
  expect(screen.getByText("Account number copied.")).toBeTruthy();
  expect(createObjectURL).not.toHaveBeenCalled();
});

test("a clipboard failure leaves the full number selected and reports the failure", async () => {
  writeText.mockRejectedValueOnce(new Error("Clipboard unavailable in test"));
  render(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={async () => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Copy" }));

  expect((await screen.findByRole("alert")).textContent).toBe(
    "Copy unavailable. Select the number to copy it.",
  );
  const input = screen.getByLabelText<HTMLInputElement>("Account number");
  expect(input.value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(FAKE_ACCOUNT_NUMBER.length);
  expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
});

test("Download exports the exact key with a fixed filename and releases its temporary URL", async () => {
  let download: { href: string; filename: string; connected: boolean } | undefined;
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    download = { href: this.href, filename: this.download, connected: this.isConnected };
  });
  render(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={async () => {}} />);
  expect(createObjectURL).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Download" }));

  expect(click).toHaveBeenCalledOnce();
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(download).toEqual({ href: FAKE_BLOB_URL, filename: "hush-account.txt", connected: true });
  expect(document.querySelector("a[download]")).toBeNull();
  const file = createObjectURL.mock.calls[0]?.[0];
  expect(file).toBeInstanceOf(Blob);
  if (!file) throw new Error("The download must create a Blob.");
  expect(file.type).toBe("text/plain;charset=utf-8");
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
  expect(content).toBe(`${FAKE_ACCOUNT_NUMBER}\n`);
  await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(FAKE_BLOB_URL));
  expect(writeText).not.toHaveBeenCalled();
});

test("a failed download still releases the URL and preserves the number", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    throw new Error("Download unavailable in test");
  });
  render(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={async () => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Download" }));

  expect(screen.getByRole("alert").textContent).toBe(
    "Download unavailable. Copy your number instead.",
  );
  expect(screen.getByLabelText<HTMLInputElement>("Account number").value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(document.querySelector("a[download]")).toBeNull();
  await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(FAKE_BLOB_URL));
});

test("failed generation offers retry without exposing save or continue actions", async () => {
  const onRetry = vi.fn(async () => {});
  const onContinue = vi.fn(async () => {});
  render(<Reveal failed onRetry={onRetry} onContinue={onContinue} />);

  expect(screen.getByRole("alert").textContent).toBe("Couldn’t generate a number. Try again.");
  expect(screen.getByLabelText<HTMLInputElement>("Account number").value).toBe("");
  for (const name of ["Copy", "Download", "Continue"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });

  expect(onRetry).toHaveBeenCalledOnce();
  expect(onContinue).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();
  expect(createObjectURL).not.toHaveBeenCalled();
});

test("Continue prevents duplicate login attempts and preserves the key if authentication fails", async () => {
  const onContinue = vi.fn().mockRejectedValue(new Error("Offline test failure"));
  render(<Reveal accountNumber={FAKE_ACCOUNT_NUMBER} onContinue={onContinue} />);
  const proceed = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });

  fireEvent.click(proceed);
  fireEvent.click(proceed);

  expect(proceed.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Copy" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Download" }).disabled).toBe(true);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn’t connect. Your number is still here.",
  );
  expect(onContinue).toHaveBeenCalledOnce();
  expect(screen.getByLabelText<HTMLInputElement>("Account number").value).toBe(FAKE_ACCOUNT_NUMBER);
  expect(proceed.disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Copy" }).disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Download" }).disabled).toBe(false);
});
