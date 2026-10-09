import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import { ComposerAddMenu } from "./ComposerAddMenu";
import type * as TextFileModule from "./lib/composer-text-file";
import { ComposerTextFileError, readComposerTextFile } from "./lib/composer-text-file";
import { flush, renderWithProps } from "./test-solid";

vi.mock("./lib/composer-text-file", async (importOriginal) => {
  const original = await importOriginal<typeof TextFileModule>();
  return { ...original, readComposerTextFile: vi.fn() };
});

const readFile = vi.mocked(readComposerTextFile);

afterEach(() => {
  vi.resetAllMocks();
});

function setup() {
  const props = { onText: vi.fn(), onError: vi.fn(), onSkills: vi.fn(), onConnectApps: vi.fn() };
  const view = renderWithProps(ComposerAddMenu, { ...props, disabled: false });
  const trigger = screen.getByRole<HTMLButtonElement>("button", { name: "Composer actions" });
  return { props, trigger, ...view };
}

function selectFile(name = "note.txt") {
  fireEvent.change(screen.getByLabelText("Attach text file", { selector: "input" }), {
    target: { files: [new File(["Draft"], name, { type: "text/plain" })] },
  });
}

test("opens from the plus button, navigates every action, and restores focus on Escape", () => {
  const { trigger } = setup();
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu", { name: "Composer actions" });
  const items = screen.getAllByRole("menuitem");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "End" });
  expect(document.activeElement).toBe(items[2]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[2]);
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("ArrowUp opens on the last action and clicking outside closes the menu", () => {
  const { trigger } = setup();
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Connect apps" }));
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("focus moving outside closes the menu", () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  const { trigger } = setup();
  fireEvent.click(trigger);
  expect(screen.getByRole("menu")).toBeTruthy();
  outside.focus();
  fireEvent.focusIn(outside);
  expect(screen.queryByRole("menu")).toBeNull();
  outside.remove();
});

test.each(["Use a skill", "Connect apps"])(
  "%s opens its destination without reclaiming focus",
  (label) => {
    const dialogControl = document.createElement("button");
    document.body.append(dialogControl);
    const { props, trigger } = setup();
    const callback = label === "Use a skill" ? props.onSkills : props.onConnectApps;
    callback.mockImplementation(() => dialogControl.focus());
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    expect(callback).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(dialogControl);
    dialogControl.remove();
  },
);

test("only offers provided actions and leaves the native text picker available", () => {
  render(() => <ComposerAddMenu onText={vi.fn()} onError={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  const input = screen.getByLabelText<HTMLInputElement>("Attach text file", { selector: "input" });
  const click = vi.spyOn(input, "click");
  fireEvent.click(screen.getByRole("menuitem", { name: "Attach text file" }));
  expect(click).toHaveBeenCalledOnce();
  expect(input.accept).toContain(".txt,.md,.csv,.json");
  expect(input.hidden).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("imports validated text to the draft only after the file is read", async () => {
  const { props } = setup();
  let complete!: (text: string) => void;
  readFile.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  selectFile();
  expect(props.onText).not.toHaveBeenCalled();
  complete("A local draft.");
  await flush(2);
  expect(props.onText).toHaveBeenCalledExactlyOnceWith("A local draft.");
  expect(props.onError).not.toHaveBeenCalled();
});

test("shows safe validation errors and does not expose unexpected errors", async () => {
  const { props } = setup();
  readFile.mockRejectedValueOnce(new ComposerTextFileError("That file is empty."));
  selectFile();
  await flush(2);
  expect(props.onError).toHaveBeenLastCalledWith("That file is empty.");
  readFile.mockRejectedValueOnce(new Error("private filename or OS path"));
  selectFile();
  await flush(2);
  expect(props.onError).toHaveBeenLastCalledWith("Couldn’t read that file. Try again.");
  expect(props.onText).not.toHaveBeenCalled();
});

test("a new selection cancels the old read and only applies the latest result", async () => {
  const { props } = setup();
  let oldResult!: (text: string) => void;
  readFile.mockReturnValueOnce(
    new Promise((resolve) => {
      oldResult = resolve;
    }),
  );
  selectFile();
  const oldSignal = readFile.mock.calls[0]?.[1];
  readFile.mockResolvedValueOnce("New draft");
  selectFile("new.txt");
  await flush(2);
  expect(oldSignal?.aborted).toBe(true);
  oldResult("Stale draft");
  await flush(2);
  expect(props.onText).toHaveBeenCalledExactlyOnceWith("New draft");
});

test("unmounting cancels pending import callbacks", async () => {
  const { props, unmount } = setup();
  let complete!: (text: string) => void;
  readFile.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  selectFile();
  const signal = readFile.mock.calls[0]?.[1];
  unmount();
  expect(signal?.aborted).toBe(true);
  complete("Stale draft");
  await flush(2);
  expect(props.onText).not.toHaveBeenCalled();
  expect(props.onError).not.toHaveBeenCalled();
});

test("disabling closes the menu and cancels an import already in progress", async () => {
  const { props, trigger, setProps } = setup();
  let complete!: (text: string) => void;
  readFile.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  selectFile();
  fireEvent.click(trigger);
  setProps({ disabled: true });
  expect(trigger.disabled).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
  complete("Stale draft");
  await flush(2);
  expect(props.onText).not.toHaveBeenCalled();
});
