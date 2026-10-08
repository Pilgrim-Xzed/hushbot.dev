import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { MessageComposer } from "./MessageComposer";

const speech = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("./lib/local-speech", () => ({
  startLocalDictation: speech.start,
  speakLocally: vi.fn(() => () => {}),
}));

type ComposerProps = ComponentProps<typeof MessageComposer>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  speech.start.mockReset();
});

function renderComposer(overrides: Partial<ComposerProps> = {}) {
  const props: ComposerProps = {
    botName: "Hush",
    value: "Keep this note.",
    onChange: vi.fn(),
    modelConnected: true,
    running: false,
    onSend: vi.fn(async () => {}),
    onStop: vi.fn(),
    ...overrides,
  };
  return {
    ...render(<MessageComposer {...props} />),
    props,
    input: screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Hush" }),
  };
}

test("Enter sends while Shift+Enter leaves the native newline behavior available", async () => {
  const { input, props } = renderComposer();

  expect(fireEvent.keyDown(input, { key: "Enter", shiftKey: true })).toBe(true);
  expect(props.onSend).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Keep this note.\nAnd this one." } });
  expect(props.onChange).toHaveBeenCalledWith("Keep this note.\nAnd this one.");

  await act(async () => {
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  });

  expect(props.onSend).toHaveBeenCalledOnce();
  expect(input.rows).toBe(1);
  expect(input.maxLength).toBe(MESSAGE_TEXT_MAX_LENGTH);
  const help = document.getElementById("composer-help");
  expect(help?.textContent).toBe("Enter to send. Shift+Enter for a new line.");
  expect(help?.className).toBe("sr-only");
  expect(input.getAttribute("aria-describedby")).toBe("composer-help composer-status");
});

test("composition confirmation never sends, including the browser's legacy IME signal", async () => {
  const { input, props } = renderComposer();

  fireEvent.compositionStart(input);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  fireEvent.compositionEnd(input);
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(true);
  expect(props.onSend).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });

  expect(props.onSend).toHaveBeenCalledOnce();
});

test.each<[string, Partial<ComposerProps>]>([
  ["an empty draft", { value: "" }],
  ["a whitespace draft", { value: " \n\t " }],
  ["a missing model", { modelConnected: false }],
  ["an unloaded chat", { disabled: true }],
  ["a plan that does not cover sending", { locked: true }],
  ["an active run", { running: true }],
  ["an oversized draft", { value: "x".repeat(MESSAGE_TEXT_MAX_LENGTH + 1) }],
])("neither Enter nor the send button sends with %s", (_reason, overrides) => {
  const { input, props } = renderComposer(overrides);
  fireEvent.keyDown(input, { key: "Enter" });
  const sendButton = screen.queryByRole<HTMLButtonElement>("button", { name: "Send message" });
  if (sendButton) {
    expect(sendButton.disabled).toBe(true);
    fireEvent.click(sendButton);
  }

  expect(props.onSend).not.toHaveBeenCalled();
  expect(input.disabled).toBe(false);
  fireEvent.change(input, { target: { value: "A new draft" } });
  expect(props.onChange).toHaveBeenCalledWith("A new draft");
});

test.each<[string, Partial<ComposerProps>, string]>([
  ["a connected model", {}, ""],
  ["a missing model", { modelConnected: false }, "No model connected"],
  ["a locked plan", { locked: true }, "Subscribe to send messages."],
  [
    "a locked plan without a model",
    { locked: true, modelConnected: false },
    "Subscribe to send messages.",
  ],
])("the status line with %s", (_reason, overrides, line) => {
  renderComposer({ onPlans: vi.fn(), ...overrides });
  expect(document.getElementById("composer-status")?.textContent).toBe(line);
  expect(screen.queryByRole("button", { name: "See plans" }) !== null).toBe(
    overrides.locked === true,
  );
});

test("a locked composer leads to the plans and outranks a failed send", async () => {
  const onPlans = vi.fn();
  const onSend = vi.fn(async () => {
    throw new Error("Refused in test");
  });
  const { props, rerender } = renderComposer({ onSend, onPlans });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  });
  expect(screen.getByText("Something went wrong.")).toBeTruthy();

  rerender(<MessageComposer {...props} locked />);

  expect(screen.queryByText("Something went wrong.")).toBeNull();
  expect(screen.getByText("Subscribe to send messages.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();
});

test("an in-flight send cannot duplicate and a failed send keeps the latest draft editable", async () => {
  let rejectSend: (error: Error) => void = () => {};
  const onSend = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSend = reject;
        }),
    )
    .mockResolvedValue(undefined);
  const { input, props, rerender } = renderComposer({ onSend });
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });

  act(() => {
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(button);
    fireEvent.keyDown(input, { key: "Enter" });
  });

  expect(onSend).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(true);
  expect(input.readOnly).toBe(false);
  fireEvent.change(input, { target: { value: "A newer draft" } });
  expect(props.onChange).toHaveBeenCalledWith("A newer draft");
  rerender(<MessageComposer {...props} value="A newer draft" />);

  await act(async () => {
    rejectSend(new Error("Offline send failure"));
  });

  expect(screen.getByText("Something went wrong.")).toBeTruthy();
  expect(input.value).toBe("A newer draft");
  expect(button.disabled).toBe(false);

  await act(async () => {
    fireEvent.click(button);
  });

  expect(onSend).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Something went wrong.")).toBeNull();
});

test("holding Enter does not send another message once the first send has finished", async () => {
  const { input, props } = renderComposer();
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });

  expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
  expect(props.onSend).toHaveBeenCalledOnce();
});

test("the active run's stop button calls only onStop", () => {
  const { props } = renderComposer({ running: true });

  fireEvent.click(screen.getByRole("button", { name: "Stop" }));

  expect(props.onStop).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
});

test("the unchanged draft resizes when its container narrows and ignores height-only changes", () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let resize: (width: number) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resize = (width) => callback([{ contentRect: { width } } as ResizeObserverEntry], this);
      }
    },
  );
  const { input, props, unmount } = renderComposer();
  let contentHeight = 96;
  Object.defineProperty(input, "scrollHeight", { get: () => contentHeight });

  expect(observe).toHaveBeenCalledExactlyOnceWith(input.parentElement);
  act(() => resize(600));
  expect(input.style.height).toBe("96px");
  expect(input.style.overflowY).toBe("hidden");

  // Its own new height must not trigger another measurement at the same width.
  contentHeight = 190;
  act(() => resize(600));
  expect(input.style.height).toBe("96px");

  // A split pane rewraps the draft without changing its text.
  act(() => resize(300));
  expect(input.style.height).toBe("140px");
  expect(input.style.overflowY).toBe("auto");
  expect(input.value).toBe(props.value);
  expect(props.onChange).not.toHaveBeenCalled();

  contentHeight = 32;
  act(() => resize(800));
  expect(input.style.height).toBe("40px");
  expect(input.style.overflowY).toBe("hidden");

  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("an empty composer offers add, record and voice; typing replaces voice with send", () => {
  const { props, rerender } = renderComposer({ value: "" });
  expect(screen.getByRole("button", { name: "Composer actions" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Record voice input" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start voice chat" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  rerender(<MessageComposer {...props} value="Hello" />);
  expect(screen.queryByRole("button", { name: "Start voice chat" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send message" })).toBeTruthy();
});

test("dictation updates the editable draft without sending and stops on request", async () => {
  let callbacks: { onText: (text: string) => void; onEnd: () => void };
  const stop = vi.fn(() => callbacks.onEnd());
  speech.start.mockImplementation(async (received) => {
    callbacks = received;
    return { stop, cancel: vi.fn() };
  });
  const { props, input } = renderComposer();
  expect(speech.start).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  });
  expect(input.readOnly).toBe(true);
  act(() => callbacks.onText("Add another thought."));
  expect(props.onChange).toHaveBeenCalledWith("Keep this note. Add another thought.");
  expect(props.onSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
  expect(stop).toHaveBeenCalledOnce();
  expect(input.readOnly).toBe(false);
});

test("canceling a pending microphone check restores the draft and ignores its late result", async () => {
  let resolve: (session: { stop: () => void; cancel: () => void }) => void = () => {};
  let signal: AbortSignal;
  speech.start.mockImplementation((_callbacks, receivedSignal) => {
    signal = receivedSignal;
    return new Promise((done) => {
      resolve = done;
    });
  });
  const { props } = renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(signal!.aborted).toBe(true);
  expect(props.onChange).toHaveBeenCalledWith("Keep this note.");
  const cancel = vi.fn();
  await act(async () => resolve({ stop: vi.fn(), cancel }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText("Listening…")).toBeNull();
});

test("unavailable local speech reports the limitation without changing or sending a draft", async () => {
  speech.start.mockRejectedValue(new Error("On-device voice input isn’t available here."));
  const { props, input } = renderComposer();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  });
  expect(screen.getByText("On-device voice input isn’t available here.")).toBeTruthy();
  expect(input.readOnly).toBe(false);
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onSend).not.toHaveBeenCalled();
});

test("switching bots aborts the active dictation", async () => {
  let signal: AbortSignal;
  speech.start.mockImplementation(async (_callbacks, receivedSignal) => {
    signal = receivedSignal;
    return { stop: vi.fn(), cancel: vi.fn() };
  });
  const { unmount } = renderComposer();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  });
  unmount();
  expect(signal!.aborted).toBe(true);
});
