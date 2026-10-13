import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, test, vi } from "vitest";
import type { ComposerWorkflow } from "./ComposerAddMenu";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { CMO_WORKFLOWS } from "./cmo-workflows";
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

function setup(workflows?: readonly ComposerWorkflow[]) {
  const props = { onText: vi.fn(), onError: vi.fn(), onSkills: vi.fn(), onConnectApps: vi.fn() };
  const view = renderWithProps(ComposerAddMenu, { ...props, workflows, disabled: false });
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

test("Start work is offered only with workflows", () => {
  const { trigger, setProps } = setup();
  fireEvent.click(trigger);
  expect(screen.queryByRole("menuitem", { name: "Start work" })).toBeNull();
  fireEvent.click(trigger);
  setProps({ workflows: [] });
  fireEvent.click(trigger);
  expect(screen.queryByRole("menuitem", { name: "Start work" })).toBeNull();
});

test("Start work swaps the same menu to the workflows and back", () => {
  setup(CMO_WORKFLOWS);
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  const start = screen.getByRole("menuitem", { name: "Start work" });
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Start work",
    "Attach text file",
    "Use a skill",
    "Connect apps",
  ]);
  expect(start.getAttribute("aria-haspopup")).toBe("menu");
  expect(start.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(start);
  const menu = screen.getByRole("menu", { name: "Start work" });
  const items = screen.getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Back from Start work",
    ...CMO_WORKFLOWS.map((workflow) => workflow.label),
  ]);
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items.at(-1));

  fireEvent.click(screen.getByRole("menuitem", { name: "Back from Start work" }));
  expect(screen.getByRole("menu", { name: "Composer actions" })).toBe(menu);
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Start work" }));
});

test("the keyboard enters and leaves Start work, and reopening starts at the root", () => {
  const { trigger } = setup(CMO_WORKFLOWS);
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(menu.getAttribute("aria-label")).toBe("Start work");
  expect(document.activeElement?.textContent).toBe(CMO_WORKFLOWS[0].label);

  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(menu.getAttribute("aria-label")).toBe("Composer actions");
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Start work" }));

  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.getByRole("menu", { name: "Composer actions" })).toBe(menu);
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Start work" }));

  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(trigger);
  expect(screen.getByRole("menu", { name: "Composer actions" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Start work" }));
});

test("picking a workflow adds its text and closes the menu", () => {
  const { props, trigger } = setup(CMO_WORKFLOWS);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: "Start work" }));
  const workflow = CMO_WORKFLOWS[2];
  fireEvent.click(screen.getByRole("menuitem", { name: workflow.label }));
  expect(props.onText).toHaveBeenCalledExactlyOnceWith(workflow.text, "workflow");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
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
  expect(props.onText).toHaveBeenCalledExactlyOnceWith("A local draft.", "file");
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
  expect(props.onText).toHaveBeenCalledExactlyOnceWith("New draft", "file");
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
