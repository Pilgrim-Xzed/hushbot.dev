import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, screen, within } from "@solidjs/testing-library";
import type { ComponentProps } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { CMO_WORKFLOWS } from "./cmo-workflows";
import { SendUnsettledError } from "./lib/pending-sends";
import { MessageComposer } from "./MessageComposer";
import { flush, renderWithProps } from "./test-solid";

const speech = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("./lib/local-speech", () => ({
  startLocalDictation: speech.start,
  speakLocally: vi.fn(() => () => {}),
}));

type ComposerProps = ComponentProps<typeof MessageComposer>;

afterEach(() => {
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
    ...renderWithProps(MessageComposer, props),
    props,
    input: screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Hush" }),
  };
}

test("Enter sends while Shift+Enter leaves the native newline behavior available", async () => {
  const { input, props } = renderComposer();

  expect(fireEvent.keyDown(input, { key: "Enter", shiftKey: true })).toBe(true);
  expect(props.onSend).not.toHaveBeenCalled();
  fireEvent.input(input, { target: { value: "Keep this note.\nAnd this one." } });
  expect(props.onChange).toHaveBeenCalledWith("Keep this note.\nAnd this one.");

  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  await flush(2);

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

  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);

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
  fireEvent.input(input, { target: { value: "A new draft" } });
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
  const { setProps } = renderComposer({ onSend, onPlans });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush(2);
  expect(screen.getByText("Something went wrong.")).toBeTruthy();

  setProps({ locked: true });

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
  const { input, props, setProps } = renderComposer({ onSend });
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });

  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(button);
  fireEvent.keyDown(input, { key: "Enter" });

  expect(onSend).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(true);
  expect(input.readOnly).toBe(false);
  fireEvent.input(input, { target: { value: "A newer draft" } });
  expect(props.onChange).toHaveBeenCalledWith("A newer draft");
  setProps({ value: "A newer draft" });

  rejectSend(new Error("Offline send failure"));
  await flush(2);

  expect(screen.getByText("Something went wrong.")).toBeTruthy();
  expect(input.value).toBe("A newer draft");
  expect(button.disabled).toBe(false);

  fireEvent.click(button);
  await flush(2);

  expect(onSend).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Something went wrong.")).toBeNull();
});

test("holding Enter does not send another message once the first send has finished", async () => {
  const { input, props } = renderComposer();
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);

  expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
  expect(props.onSend).toHaveBeenCalledOnce();
});

test("the active run's stop button calls only onStop", () => {
  const { props } = renderComposer({ running: true });

  fireEvent.click(screen.getByRole("button", { name: "Stop" }));

  expect(props.onStop).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
});

test("a stop in flight disables Stop and says Stopping…", () => {
  const { props, setProps } = renderComposer({ running: true, stopPhase: "requested" });
  const stop = screen.getByRole<HTMLButtonElement>("button", { name: "Stop" });
  const status = () => document.getElementById("composer-status");

  expect(stop.disabled).toBe(true);
  expect(stop.getAttribute("aria-describedby")).toBe("composer-status");
  expect(status()?.textContent).toBe("Stopping…");
  // The wait is announced, unlike a reply on its way.
  expect(status()?.getAttribute("aria-live")).toBe("polite");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  fireEvent.click(stop);
  expect(props.onStop).not.toHaveBeenCalled();

  // The press is over: the run's own wait reads as before.
  setProps({ stopPhase: undefined });
  expect(stop.disabled).toBe(false);
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.getAttribute("aria-live")).toBe("off");
});

test("a stop the server marked says Stopping… and keeps Stop pressable", () => {
  const { props } = renderComposer({ running: true, stopPhase: "stopping" });
  const stop = screen.getByRole<HTMLButtonElement>("button", { name: "Stop" });
  const status = () => document.getElementById("composer-status");

  expect(stop.disabled).toBe(false);
  expect(status()?.textContent).toBe("Stopping…");
  expect(status()?.getAttribute("aria-live")).toBe("polite");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  fireEvent.click(stop);
  expect(props.onStop).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
});

test("a refused stop keeps Stop pressable and says Couldn’t stop", () => {
  const { props } = renderComposer({ running: true, stopPhase: "failed" });
  const stop = screen.getByRole<HTMLButtonElement>("button", { name: "Stop" });
  const status = () => document.getElementById("composer-status");

  expect(stop.disabled).toBe(false);
  expect(status()?.textContent).toBe("Couldn’t stop");
  expect(status()?.classList.contains("text-danger")).toBe(true);
  expect(status()?.getAttribute("aria-live")).toBe("polite");
  fireEvent.click(stop);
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
  // Measured once on mount, with nothing to measure in this environment.
  expect(input.style.height).toBe("40px");
  let contentHeight = 96;
  Object.defineProperty(input, "scrollHeight", { get: () => contentHeight });

  expect(observe).toHaveBeenCalledExactlyOnceWith(input.parentElement);
  resize(600);
  expect(input.style.height).toBe("96px");
  expect(input.style.overflowY).toBe("hidden");

  // Its own new height must not trigger another measurement at the same width.
  contentHeight = 190;
  resize(600);
  expect(input.style.height).toBe("96px");

  // A split pane rewraps the draft without changing its text.
  resize(300);
  expect(input.style.height).toBe("140px");
  expect(input.style.overflowY).toBe("auto");
  expect(input.value).toBe(props.value);
  expect(props.onChange).not.toHaveBeenCalled();

  contentHeight = 32;
  resize(800);
  expect(input.style.height).toBe("40px");
  expect(input.style.overflowY).toBe("hidden");

  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("the field invites a message to the bot, or whatever the caller asks for instead", () => {
  const { input, setProps } = renderComposer({ value: "" });
  expect(input.placeholder).toBe("Message Hush…");
  setProps({ placeholder: "Describe your product…" });
  expect(input.placeholder).toBe("Describe your product…");
  setProps({ placeholder: undefined });
  expect(input.placeholder).toBe("Message Hush…");
});

test("an empty composer offers add, record and voice; typing replaces voice with send", () => {
  const { setProps } = renderComposer({ value: "" });
  expect(screen.getByRole("button", { name: "Composer actions" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Record voice input" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start voice chat" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  setProps({ value: "Hello" });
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
  fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  await flush(2);
  expect(input.readOnly).toBe(true);
  callbacks!.onText("Add another thought.");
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
  resolve({ stop: vi.fn(), cancel });
  await flush(2);
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.queryByText("Listening…")).toBeNull();
});

test("unavailable local speech reports the limitation without changing or sending a draft", async () => {
  speech.start.mockRejectedValue(new Error("On-device voice input isn’t available here."));
  const { props, input } = renderComposer();
  fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  await flush(2);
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
  fireEvent.click(screen.getByRole("button", { name: "Record voice input" }));
  await flush(2);
  unmount();
  expect(signal!.aborted).toBe(true);
});

function pickWorkflow(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Start work" }));
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
}

test("a workflow is added after the owner's draft and focuses the field", () => {
  const workflow = CMO_WORKFLOWS[0];
  const { input, props, setProps } = renderComposer({
    value: "Keep this note.\n",
    workflows: CMO_WORKFLOWS,
  });
  pickWorkflow(workflow.label);
  expect(props.onChange).toHaveBeenLastCalledWith(`Keep this note.\n\n${workflow.text}`);
  expect(document.activeElement).toBe(input);

  setProps({ value: "" });
  pickWorkflow(workflow.label);
  expect(props.onChange).toHaveBeenLastCalledWith(workflow.text);
});

test("a workflow that would pass the limit keeps the draft and says why", () => {
  const draft = "x".repeat(MESSAGE_TEXT_MAX_LENGTH - 10);
  const { props } = renderComposer({ value: draft, workflows: CMO_WORKFLOWS });
  pickWorkflow(CMO_WORKFLOWS[0].label);
  expect(props.onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toContain(
    "That won’t fit. Shorten your draft first.",
  );
});

test("an attached file is added after the draft, and one that won’t fit keeps its own notice", async () => {
  const attach = (text: string) =>
    fireEvent.change(screen.getByLabelText("Attach text file", { selector: "input" }), {
      target: { files: [new File([text], "note.txt", { type: "text/plain" })] },
    });
  const { props, setProps } = renderComposer({ value: "Keep this note.\n" });
  attach("From a file.");
  await vi.waitFor(() =>
    expect(props.onChange).toHaveBeenLastCalledWith("Keep this note.\n\nFrom a file."),
  );

  setProps({ value: "x".repeat(MESSAGE_TEXT_MAX_LENGTH - 5) });
  attach("From a file.");
  await vi.waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "That file won’t fit. Choose a shorter file or clear your draft.",
    ),
  );
  expect(props.onChange).toHaveBeenCalledOnce();
});

const ROW_MODELS = [
  { id: "test/default-model", name: "Default Model", contextWindow: 200_000 },
  { id: "test/other-model", name: "Other Model", contextWindow: 100_000 },
];

test("the row under the field offers the reply choices beside any status", async () => {
  const onSettings = vi.fn();
  const onSend = vi.fn(async () => {
    throw new Error("Refused in test");
  });
  const { setProps } = renderComposer({
    onSend,
    onPlans: vi.fn(),
    settings: { effort: "medium", autoApprove: false },
    onSettings,
    models: ROW_MODELS,
    contextTokens: 24_000,
  });
  const status = document.getElementById("composer-status");
  const row = status?.parentElement;
  expect(status?.getAttribute("aria-live")).toBe("polite");
  expect(row?.hasAttribute("data-controls")).toBe(true);
  expect(screen.getByRole("button", { name: "Approval: Ask first" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Model: Default Model" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Effort: Medium" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "12% of context used" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Effort: Medium" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "High" }));
  expect(onSettings).toHaveBeenCalledExactlyOnceWith({ effort: "high" });

  // A failed send says so first, and the choices stay.
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await flush(2);
  expect(status?.textContent).toBe("Something went wrong.");
  expect(row?.firstElementChild).toBe(status);
  expect(screen.getByRole("button", { name: "Approval: Ask first" })).toBeTruthy();

  // A locked plan or a missing model leaves only its status and the way out.
  setProps({ locked: true });
  expect(status?.textContent).toBe("Subscribe to send messages.");
  expect(screen.getByRole("button", { name: "See plans" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Approval:/ })).toBeNull();
  expect(row?.hasAttribute("data-controls")).toBe(false);
  setProps({ locked: false, modelConnected: false });
  fireEvent.input(screen.getByRole("textbox", { name: "Message Hush" }), {
    target: { value: "Keep this note too." },
  });
  expect(status?.textContent).toBe("No model connected");
  expect(screen.queryByRole("button", { name: /^Effort:/ })).toBeNull();
  expect(screen.queryByRole("img", { name: /context/ })).toBeNull();
});

test("the line under the field says a reply is on its way, without announcing it, and clears after", () => {
  const { setProps } = renderComposer({ running: true });
  const status = () => document.getElementById("composer-status");
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.getAttribute("aria-live")).toBe("off");
  setProps({ running: false });
  expect(status()?.textContent).toBe("");
  expect(status()?.getAttribute("aria-live")).toBe("polite");
});

test("a send refused because a reply was already on its way reads the same wait, not a failure", async () => {
  const onSend = vi.fn(async () => {
    throw new ORPCError("CONFLICT", { status: 409 });
  });
  const { input } = renderComposer({ onSend });
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(onSend).toHaveBeenCalledOnce();
  const status = () => document.getElementById("composer-status");
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  // Any other failure still says so, aloud.
  onSend.mockRejectedValueOnce(new Error("offline"));
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(status()?.textContent).toBe("Something went wrong.");
  expect(status()?.getAttribute("aria-live")).toBe("polite");
  // The typed busy refusal reads exactly like CONFLICT.
  onSend.mockRejectedValueOnce(
    new ORPCError("RUN_ACTIVE", { status: 409, message: "A run is active" }),
  );
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(onSend).toHaveBeenCalledTimes(3);
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  // An unsettled send is no failure: its words wait in the pending send, whose line takes over.
  onSend.mockRejectedValueOnce(new SendUnsettledError());
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(onSend).toHaveBeenCalledTimes(4);
  expect(status()?.textContent).toBe("");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  // A plain failure after it still says so.
  onSend.mockRejectedValueOnce(new Error("offline"));
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(status()?.textContent).toBe("Something went wrong.");
  expect(status()?.classList.contains("text-danger")).toBe(true);
});

test("a pending send reads Sending…, blocks the field's send, and offers Retry once it is waiting", async () => {
  const retry = vi.fn();
  const { input, props, setProps } = renderComposer({
    pending: { phase: "sending", retry },
    onPlans: vi.fn(),
  });
  const status = () => document.getElementById("composer-status");
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  const retryButton = () => screen.queryByRole("button", { name: "Retry" });
  expect(status()?.textContent).toBe("Sending…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(props.onSend).not.toHaveBeenCalled();
  // Drafting goes on meanwhile; an attempt on its way offers no Retry.
  expect(input.readOnly).toBe(false);
  expect(retryButton()).toBeNull();

  // Waiting to go again: the same line, and Retry asks for the next try.
  setProps({ pending: { phase: "unsent", retry } });
  expect(status()?.textContent).toBe("Sending…");
  expect(send.disabled).toBe(true);
  (retryButton() as HTMLElement).focus();
  fireEvent.click(retryButton() as HTMLElement);
  expect(retry).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
  // The button goes once the send is on its way again: focus stays in the composer's field.
  expect(document.activeElement).toBe(input);
  // The lock outranks it and hides Retry.
  setProps({ locked: true });
  expect(status()?.textContent).toBe("Subscribe to send messages.");
  expect(retryButton()).toBeNull();
  setProps({ locked: false });

  // Refused for good, its words back in the field: the field sends again, and the line says why.
  setProps({ pending: { phase: "refused", refusal: "failed", retry } });
  expect(status()?.textContent).toBe("Something went wrong.");
  expect(status()?.classList.contains("text-danger")).toBe(true);
  expect(send.disabled).toBe(false);
  expect(retryButton()).toBeNull();
  setProps({ pending: { phase: "refused", refusal: "busy", retry } });
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  expect(send.disabled).toBe(false);

  // Settled: the line clears.
  setProps({ pending: undefined });
  expect(status()?.textContent).toBe("");
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  await flush(2);
  expect(props.onSend).toHaveBeenCalledOnce();
});

test("a pending send's line never takes the danger colour of an earlier failure", async () => {
  const retry = vi.fn();
  const { input, setProps } = renderComposer({
    onSend: vi.fn(async () => {
      throw new Error("offline");
    }),
  });
  const status = () => document.getElementById("composer-status");
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  expect(status()?.textContent).toBe("Something went wrong.");
  expect(status()?.classList.contains("text-danger")).toBe(true);
  // Something else sent meanwhile (a card, the voice dialog): its progress is no failure.
  setProps({ pending: { phase: "sending", retry } });
  expect(status()?.textContent).toBe("Sending…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  setProps({ pending: { phase: "unsent", retry } });
  expect(status()?.textContent).toBe("Sending…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  setProps({ pending: { phase: "refused", refusal: "busy", retry } });
  expect(status()?.textContent).toBe("Waiting for reply…");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  // Settled, the earlier failure is what the line says again.
  setProps({ pending: undefined });
  expect(status()?.textContent).toBe("Something went wrong.");
  expect(status()?.classList.contains("text-danger")).toBe(true);
});

test("the voice dialog says Sending… and sends nothing while the composer's send is pending", () => {
  const onVoiceSend = vi.fn(async () => {});
  renderComposer({ value: "", pending: { phase: "unsent", retry: vi.fn() }, onVoiceSend });
  fireEvent.click(screen.getByRole("button", { name: "Start voice chat" }));
  const dialog = within(screen.getByRole("dialog", { name: "Voice with Hush" }));
  expect(dialog.getByRole("status").textContent).toBe("Sending…");
  fireEvent.input(dialog.getByRole("textbox", { name: "Voice message" }), {
    target: { value: "Another thought" },
  });
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Start recording" }).disabled).toBe(
    true,
  );
  expect(onVoiceSend).not.toHaveBeenCalled();
});

test("archived: the field reads only, nothing sends, settings hide, and Restore calls back", async () => {
  const onRestore = vi.fn();
  const retry = vi.fn();
  const { input, props, setProps } = renderComposer({
    archived: true,
    onRestore,
    onPlans: vi.fn(),
    settings: { effort: "medium", autoApprove: false },
    onSettings: vi.fn(),
    models: ROW_MODELS,
    pending: { phase: "unsent", retry },
  });
  const status = () => document.getElementById("composer-status");
  expect(input.readOnly).toBe(true);
  expect(status()?.textContent).toBe("Archived.");
  expect(status()?.classList.contains("text-danger")).toBe(false);
  expect(document.querySelector(".message-composer")?.hasAttribute("data-archived")).toBe(true);
  // Nothing sends: not Enter, not the button, and no Retry of the send waiting for the restore.
  fireEvent.keyDown(input, { key: "Enter" });
  await flush(2);
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  fireEvent.click(send);
  await flush(2);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(retry).not.toHaveBeenCalled();
  // The reply choices and the tools go while the task is shelved.
  expect(screen.queryByRole("button", { name: /^Approval:/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Effort:/ })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Record voice input" }).disabled,
  ).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Composer actions" }).disabled).toBe(
    true,
  );
  // Archived outranks the plan's line.
  setProps({ locked: true });
  expect(status()?.textContent).toBe("Archived.");
  setProps({ locked: false });

  const restore = screen.getByRole("button", { name: "Restore" });
  restore.focus();
  fireEvent.click(restore);
  expect(onRestore).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();

  // A stray run on the shelved task can still be stopped.
  setProps({ running: true });
  expect(status()?.textContent).toBe("Archived.");
  const stop = screen.getByRole<HTMLButtonElement>("button", { name: "Stop" });
  expect(stop.disabled).toBe(false);
  fireEvent.click(stop);
  expect(props.onStop).toHaveBeenCalledOnce();
  setProps({ running: false });

  // Restored: the field and its choices return, and the waiting send offers Retry again. Focus,
  // on the Restore button that went, moves on to the field.
  restore.focus();
  setProps({ archived: false });
  expect(document.activeElement).toBe(input);
  expect(input.readOnly).toBe(false);
  expect(status()?.textContent).toBe("Sending…");
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Effort: Medium" })).toBeTruthy();
});
