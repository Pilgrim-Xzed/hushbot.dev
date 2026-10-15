import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { ComponentProps } from "solid-js";
import { createSignal, Show } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";
import { ComposerVoiceDialog } from "./ComposerVoiceDialog";
import { speakLocally, startLocalDictation } from "./lib/local-speech";
import { SendUnsettledError } from "./lib/pending-sends";
import { flush, renderWithProps } from "./test-solid";

vi.mock("./lib/local-speech", () => ({
  startLocalDictation: vi.fn(),
  speakLocally: vi.fn(),
}));

type VoiceProps = ComponentProps<typeof ComposerVoiceDialog>;

const props = {
  botName: "Scout",
  running: false,
  modelConnected: true,
  onSend: vi.fn(async () => {}),
  onClose: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(startLocalDictation).mockResolvedValue({ stop: vi.fn(), cancel: vi.fn() });
  vi.mocked(speakLocally).mockReturnValue(vi.fn());
});

test("voice waits for a gesture and reviews a local transcript before sending", async () => {
  const stop = vi.fn(() => vi.mocked(startLocalDictation).mock.calls[0]?.[0].onEnd());
  vi.mocked(startLocalDictation).mockResolvedValue({ stop, cancel: vi.fn() });
  render(() => <ComposerVoiceDialog {...props} />);
  expect(startLocalDictation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Listening on this device"),
  );
  vi.mocked(startLocalDictation).mock.calls[0]?.[0].onText("Look at my screen");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Look at my screen");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
  expect(props.onSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
  expect(stop).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(props.onSend).toHaveBeenCalledExactlyOnceWith("Look at my screen"));
});

test.each([
  [{ locked: true }, "Subscribe to send messages."],
  [{ disabled: true }, "Loading chat…"],
  [{ running: true }, "Waiting for reply…"],
  [{ modelConnected: false }, "No model connected"],
  [{ pending: true }, "Sending…"],
])("voice respects the existing send gate %j", (gate, message) => {
  render(() => <ComposerVoiceDialog {...props} {...gate} />);
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "My draft" } });
  const record = screen.getByRole<HTMLButtonElement>("button", { name: "Start recording" });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(record.disabled).toBe(true);
  expect(send.disabled).toBe(true);
  fireEvent.click(record);
  fireEvent.click(send);
  expect(startLocalDictation).not.toHaveBeenCalled();
  expect(props.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe(message);
});

test("unsupported recording is honest, sends nothing, and keeps typed text", async () => {
  vi.mocked(startLocalDictation).mockRejectedValue(new Error("unavailable"));
  render(() => <ComposerVoiceDialog {...props} />);
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Keep this" } });
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("unavailable"));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Keep this");
  expect(props.onSend).not.toHaveBeenCalled();
});

test("failed sends retain the complete draft for retry", async () => {
  props.onSend.mockRejectedValueOnce(new Error("offline"));
  render(() => <ComposerVoiceDialog {...props} />);
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Save my work" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Couldn’t send"));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Save my work");
  expect(speakLocally).not.toHaveBeenCalled();
});

test("an unsettled send leaves the dialog without an error and hands the words to the composer's pending send", async () => {
  props.onSend.mockRejectedValueOnce(new SendUnsettledError());
  const { setProps } = renderWithProps<VoiceProps>(ComposerVoiceDialog, { ...props });
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.input(field, { target: { value: "Save my work" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(field.value).toBe(""));
  expect(props.onSend).toHaveBeenCalledExactlyOnceWith("Save my work");
  expect(screen.getByRole("status").textContent).not.toContain("Couldn’t send");
  // The composer's pending send speaks for it here too, and nothing else sends meanwhile.
  setProps({ pending: true });
  expect(screen.getByRole("status").textContent).toBe("Sending…");
  fireEvent.input(field, { target: { value: "Another thought" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
  expect(send.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start recording" }).disabled).toBe(
    true,
  );
  // Settled, the dialog sends again.
  setProps({ pending: false });
  expect(send.disabled).toBe(false);
  expect(speakLocally).not.toHaveBeenCalled();
});

test("recording appends once to an existing draft and stays within the message limit", async () => {
  render(() => <ComposerVoiceDialog {...props} />);
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "First" } });
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Listening on this device"),
  );
  const callbacks = vi.mocked(startLocalDictation).mock.calls[0]?.[0];
  callbacks?.onText("second");
  callbacks?.onText("second sentence");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("First second sentence");
  callbacks?.onText("a".repeat(MESSAGE_TEXT_MAX_LENGTH + 100));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value.length).toBe(
    MESSAGE_TEXT_MAX_LENGTH,
  );
});

test("typed text past the limit is cut in the field itself", () => {
  render(() => <ComposerVoiceDialog {...props} />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.input(field, { target: { value: "a".repeat(MESSAGE_TEXT_MAX_LENGTH + 5) } });
  expect(field.value.length).toBe(MESSAGE_TEXT_MAX_LENGTH);
  fireEvent.input(field, { target: { value: "a".repeat(MESSAGE_TEXT_MAX_LENGTH + 9) } });
  expect(field.value.length).toBe(MESSAGE_TEXT_MAX_LENGTH);
});

test("only a new reply to the dialog's own successful send is read aloud", async () => {
  const initial = { id: "previous", text: "An earlier reply" };
  const { setProps } = renderWithProps<VoiceProps>(ComposerVoiceDialog, {
    ...props,
    reply: initial,
  });
  expect(speakLocally).not.toHaveBeenCalled();
  setProps({ reply: { id: "unrelated", text: "Another reply" } });
  expect(speakLocally).not.toHaveBeenCalled();
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(""));
  expect(speakLocally).not.toHaveBeenCalled();
  setProps({ reply: { id: "new-reply", text: "Hello back" } });
  await waitFor(() => expect(speakLocally).toHaveBeenCalledOnce());
  expect(vi.mocked(speakLocally).mock.calls[0]?.[0]).toBe("Hello back");
  setProps({ reply: { id: "new-reply", text: "Hello back" } });
  expect(speakLocally).toHaveBeenCalledOnce();
});

test("failed sends do not read a subsequent reply", async () => {
  props.onSend.mockRejectedValueOnce(new Error("offline"));
  const { setProps } = renderWithProps<VoiceProps>(ComposerVoiceDialog, { ...props });
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Couldn’t send"));
  setProps({ reply: { id: "another", text: "Another reply" } });
  expect(speakLocally).not.toHaveBeenCalled();
});

test("unavailable local playback points to the chat without pretending to speak", async () => {
  vi.mocked(speakLocally).mockImplementation(() => {
    throw new Error("unavailable");
  });
  const { setProps } = renderWithProps<VoiceProps>(ComposerVoiceDialog, { ...props });
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(""));
  setProps({ reply: { id: "reply", text: "Hello" } });
  expect(screen.getByRole("status").textContent).toBe(
    "Read-aloud is unavailable. Your reply is in chat.",
  );
  expect(screen.queryByRole("button", { name: "Stop playback" })).toBeNull();
});

test("closing while microphone availability is pending aborts and ignores late results", async () => {
  let resolve!: (session: { stop(): void; cancel(): void }) => void;
  vi.mocked(startLocalDictation).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const cancel = vi.fn();
  render(() => <ComposerVoiceDialog {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  const signal = vi.mocked(startLocalDictation).mock.calls[0]?.[1];
  fireEvent.click(screen.getByRole("button", { name: "Close voice" }));
  expect(signal?.aborted).toBe(true);
  resolve({ stop: vi.fn(), cancel });
  await flush(2);
  expect(cancel).toHaveBeenCalledOnce();
  vi.mocked(startLocalDictation).mock.calls[0]?.[0].onText("Late text");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("");
  expect(props.onClose).toHaveBeenCalledOnce();
});

test("losing access cancels the microphone and preserves the existing transcript", async () => {
  const cancel = vi.fn();
  vi.mocked(startLocalDictation).mockResolvedValue({ stop: vi.fn(), cancel });
  const { setProps } = renderWithProps<VoiceProps>(ComposerVoiceDialog, {
    ...props,
    locked: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Listening on this device"),
  );
  vi.mocked(startLocalDictation).mock.calls[0]?.[0].onText("Keep my draft");
  setProps({ locked: true });
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Keep my draft");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send message" }).disabled).toBe(
    true,
  );
});

test("Escape cancels capture, closes the dialog, and returns keyboard focus", async () => {
  const cancel = vi.fn();
  vi.mocked(startLocalDictation).mockResolvedValue({ stop: vi.fn(), cancel });
  function Harness() {
    const [open, setOpen] = createSignal(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open voice
        </button>
        <Show when={open()}>
          <ComposerVoiceDialog {...props} onClose={() => setOpen(false)} />
        </Show>
      </>
    );
  }
  render(() => <Harness />);
  const trigger = screen.getByRole("button", { name: "Open voice" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("Listening on this device"),
  );
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("unmount cancels the dialog's own speech", async () => {
  const cancel = vi.fn();
  vi.mocked(speakLocally).mockReturnValue(cancel);
  const { setProps, unmount } = renderWithProps<VoiceProps>(ComposerVoiceDialog, { ...props });
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(""));
  setProps({ reply: { id: "reply", text: "Hello" } });
  expect(speakLocally).toHaveBeenCalledOnce();
  unmount();
  expect(cancel).toHaveBeenCalledOnce();
});
