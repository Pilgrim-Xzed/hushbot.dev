import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  mergeProps,
  onCleanup,
  Switch,
} from "solid-js";
import { speakLocally, startLocalDictation } from "./lib/local-speech";
import { SendUnsettledError } from "./lib/pending-sends";
import { createModalDialog } from "./lib/solid";

/** What the field says while a reply is on its way, in the composer and here. */
export const WAITING_FOR_REPLY = "Waiting for reply…";
/** The composer's send is on its way, or waits to go again: here and in the composer. */
export const SENDING = "Sending…";

type ComposerVoiceDialogProps = {
  botName: string;
  locked?: boolean;
  disabled?: boolean;
  running: boolean;
  modelConnected: boolean;
  /** The bot's send is on its way or waits to retry: nothing else sends meanwhile. */
  pending?: boolean;
  onSend: (text: string) => Promise<void>;
  reply?: { id: string; text: string };
  onClose: () => void;
};

type Recording = "idle" | "starting" | "listening" | "stopping";

export function ComposerVoiceDialog(rawProps: ComposerVoiceDialogProps) {
  const props = mergeProps({ locked: false, disabled: false, pending: false }, rawProps);
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  let closeButton!: HTMLButtonElement;
  let closed = false;
  let generation = 0;
  let abort: AbortController | null = null;
  let recorder: { stop(): void; cancel(): void } | null = null;
  let playback: (() => void) | null = null;
  let submitting = false;
  const [recording, setRecording] = createSignal<Recording>("idle");
  const [draft, setDraft] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [speaking, setSpeaking] = createSignal(false);
  const [awaitingReply, setAwaitingReply] = createSignal<{ previousId?: string } | null>(null);
  const available = () =>
    !props.locked && !props.disabled && !props.running && props.modelConnected && !props.pending;
  const canRecord = () => available() && !busy() && recording() === "idle";
  const canSend = () =>
    available() &&
    !busy() &&
    recording() === "idle" &&
    draft().trim().length > 0 &&
    draft().trim().length <= MESSAGE_TEXT_MAX_LENGTH;

  const cancelRecording = () => {
    generation += 1;
    abort?.abort();
    abort = null;
    recorder?.cancel();
    recorder = null;
  };

  const cancelPlayback = () => {
    playback?.();
    playback = null;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    cancelRecording();
    cancelPlayback();
    props.onClose();
  };

  createModalDialog(() => dialog, {
    open: () => true,
    onRequestClose: close,
    initialFocus: () => closeButton,
  });
  onCleanup(() => {
    cancelRecording();
    cancelPlayback();
  });

  createEffect(() => {
    if (available()) return;
    cancelRecording();
    cancelPlayback();
    setRecording("idle");
    setSpeaking(false);
    if (props.locked || props.disabled || !props.modelConnected) setAwaitingReply(null);
  });

  createEffect(() => {
    const reply = props.reply;
    const awaiting = awaitingReply();
    if (
      !available() ||
      busy() ||
      !awaiting ||
      !reply?.text.trim() ||
      reply.id === awaiting.previousId ||
      closed
    ) {
      return;
    }
    setAwaitingReply(null);
    cancelPlayback();
    setSpeaking(true);
    try {
      playback = speakLocally(
        reply.text,
        () => {
          if (!closed) setSpeaking(false);
        },
        () => {
          if (closed) return;
          setSpeaking(false);
          setError("Read-aloud is unavailable. Your reply is in chat.");
        },
      );
    } catch {
      setSpeaking(false);
      setError("Read-aloud is unavailable. Your reply is in chat.");
    }
  });

  const startRecording = async () => {
    if (!canRecord() || abort || closed) return;
    cancelPlayback();
    setSpeaking(false);
    setAwaitingReply(null);
    setError("");
    setRecording("starting");
    const controller = new AbortController();
    abort = controller;
    const current = ++generation;
    const prefix = draft().trimEnd();
    let ended = false;
    const active = () => !closed && generation === current && !controller.signal.aborted;
    try {
      const session = await startLocalDictation(
        {
          onText: (text) => {
            if (!active()) return;
            setDraft(
              `${prefix}${prefix && text ? " " : ""}${text}`.slice(0, MESSAGE_TEXT_MAX_LENGTH),
            );
          },
          onEnd: () => {
            ended = true;
            if (!active()) return;
            recorder = null;
            abort = null;
            setRecording("idle");
          },
          onError: (message) => {
            ended = true;
            if (!active()) return;
            recorder = null;
            abort = null;
            setRecording("idle");
            setError(message);
          },
        },
        controller.signal,
      );
      if (!active() || ended) {
        session.cancel();
        return;
      }
      recorder = session;
      setRecording("listening");
    } catch {
      if (!active()) return;
      abort = null;
      setRecording("idle");
      setError("On-device recording is unavailable. You can type your message below.");
    }
  };

  const stopRecording = () => {
    if (!recorder) {
      cancelRecording();
      setRecording("idle");
      return;
    }
    setRecording("stopping");
    recorder.stop();
  };

  const send = async () => {
    if (!canSend() || submitting || closed) return;
    const text = draft().trim();
    submitting = true;
    setBusy(true);
    setError("");
    cancelPlayback();
    setSpeaking(false);
    setAwaitingReply({ previousId: props.reply?.id });
    try {
      await props.onSend(text);
      if (!closed) setDraft("");
    } catch (error) {
      if (closed) return;
      setAwaitingReply(null);
      // The words wait in the composer's pending send, which says so and retries.
      if (error instanceof SendUnsettledError) setDraft("");
      else setError("Couldn’t send. Your message is still here.");
    } finally {
      submitting = false;
      if (!closed) setBusy(false);
    }
  };

  const status = createMemo(() =>
    props.locked
      ? "Subscribe to send messages."
      : props.disabled
        ? "Loading chat…"
        : !props.modelConnected
          ? "No model connected"
          : error() ||
            (recording() === "starting"
              ? "Preparing microphone…"
              : recording() === "listening"
                ? "Listening on this device"
                : recording() === "stopping"
                  ? "Finishing recording…"
                  : busy() || props.pending
                    ? SENDING
                    : props.running || awaitingReply()
                      ? WAITING_FOR_REPLY
                      : speaking()
                        ? "Reading reply"
                        : draft()
                          ? "Review, then send"
                          : "Tap the microphone to start"),
  );

  return (
    <dialog
      ref={dialog}
      class="composer-voice-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-status`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)"),
        ];
        const index = controls.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
        }
      }}
    >
      <div class="composer-voice-heading">
        <h2 id={`${id}-title`}>Voice with {props.botName}</h2>
        <button
          ref={closeButton}
          type="button"
          class="icon-btn composer-voice-close"
          aria-label="Close voice"
          onClick={close}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" />
          </svg>
        </button>
      </div>
      <div
        class="composer-voice-orb"
        data-active={recording() === "listening" || speaking() || undefined}
        aria-hidden="true"
      >
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      <p id={`${id}-status`} role="status" class="composer-voice-state">
        {status()}
      </p>
      <textarea
        class="composer-voice-transcript"
        aria-label="Voice message"
        placeholder="Your words appear here…"
        rows={3}
        maxlength={MESSAGE_TEXT_MAX_LENGTH}
        value={draft()}
        readonly={recording() !== "idle" || busy()}
        onInput={(event) => {
          const next = event.currentTarget.value.slice(0, MESSAGE_TEXT_MAX_LENGTH);
          // A trimmed value equal to the current draft would leave the DOM untouched.
          if (next !== event.currentTarget.value) event.currentTarget.value = next;
          setDraft(next);
          setError("");
        }}
      />
      <div class="composer-voice-controls">
        <Switch
          fallback={
            <button
              type="button"
              class="btn secondary"
              aria-label="Start recording"
              disabled={!canRecord()}
              onClick={() => void startRecording()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="9" y="3" width="6" height="12" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" />
              </svg>
              Record
            </button>
          }
        >
          <Match when={recording() !== "idle"}>
            <button
              type="button"
              class="btn secondary"
              disabled={recording() === "stopping"}
              onClick={stopRecording}
            >
              Stop recording
            </button>
          </Match>
          <Match when={speaking()}>
            <button
              type="button"
              class="btn secondary"
              onClick={() => {
                cancelPlayback();
                setSpeaking(false);
              }}
            >
              Stop playback
            </button>
          </Match>
        </Switch>
        <button type="button" class="btn" disabled={!canSend()} onClick={() => void send()}>
          Send message
        </button>
      </div>
    </dialog>
  );
}
