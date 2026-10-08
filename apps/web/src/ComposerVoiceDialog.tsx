import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { speakLocally, startLocalDictation } from "./lib/local-speech";

type ComposerVoiceDialogProps = {
  botName: string;
  locked?: boolean;
  disabled?: boolean;
  running: boolean;
  modelConnected: boolean;
  onSend: (text: string) => Promise<void>;
  reply?: { id: string; text: string };
  onClose: () => void;
};

type Recording = "idle" | "starting" | "listening" | "stopping";

export function ComposerVoiceDialog({
  botName,
  locked = false,
  disabled = false,
  running,
  modelConnected,
  onSend,
  reply,
  onClose,
}: ComposerVoiceDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const closed = useRef(false);
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const recorder = useRef<{ stop(): void; cancel(): void } | null>(null);
  const playback = useRef<(() => void) | null>(null);
  const submitting = useRef(false);
  const [recording, setRecording] = useState<Recording>("idle");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState<{ previousId?: string } | null>(null);
  const available = !locked && !disabled && !running && modelConnected;
  const canRecord = available && !busy && recording === "idle";
  const canSend =
    available &&
    !busy &&
    recording === "idle" &&
    draft.trim().length > 0 &&
    draft.trim().length <= MESSAGE_TEXT_MAX_LENGTH;

  const cancelRecording = useCallback(() => {
    generation.current += 1;
    abort.current?.abort();
    abort.current = null;
    recorder.current?.cancel();
    recorder.current = null;
  }, []);

  const cancelPlayback = useCallback(() => {
    playback.current?.();
    playback.current = null;
  }, []);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    cancelRecording();
    cancelPlayback();
    onClose();
  };

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    alive.current = true;
    closed.current = false;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    closeButton.current?.focus();
    return () => {
      alive.current = false;
      cancelRecording();
      cancelPlayback();
      if (typeof node.close === "function") node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [cancelRecording, cancelPlayback]);

  useEffect(() => {
    if (available) return;
    cancelRecording();
    cancelPlayback();
    setRecording("idle");
    setSpeaking(false);
    if (locked || disabled || !modelConnected) setAwaitingReply(null);
  }, [available, locked, disabled, modelConnected, cancelRecording, cancelPlayback]);

  useEffect(() => {
    if (
      !available ||
      busy ||
      !awaitingReply ||
      !reply?.text.trim() ||
      reply.id === awaitingReply.previousId ||
      closed.current
    ) {
      return;
    }
    setAwaitingReply(null);
    cancelPlayback();
    setSpeaking(true);
    try {
      playback.current = speakLocally(
        reply.text,
        () => {
          if (alive.current && !closed.current) setSpeaking(false);
        },
        () => {
          if (!alive.current || closed.current) return;
          setSpeaking(false);
          setError("Read-aloud is unavailable. Your reply is in chat.");
        },
      );
    } catch {
      setSpeaking(false);
      setError("Read-aloud is unavailable. Your reply is in chat.");
    }
  }, [available, busy, awaitingReply, reply, cancelPlayback]);

  const startRecording = async () => {
    if (!canRecord || abort.current || closed.current) return;
    cancelPlayback();
    setSpeaking(false);
    setAwaitingReply(null);
    setError("");
    setRecording("starting");
    const controller = new AbortController();
    abort.current = controller;
    const current = ++generation.current;
    const prefix = draft.trimEnd();
    let ended = false;
    const active = () =>
      alive.current &&
      !closed.current &&
      generation.current === current &&
      !controller.signal.aborted;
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
            recorder.current = null;
            abort.current = null;
            setRecording("idle");
          },
          onError: (message) => {
            ended = true;
            if (!active()) return;
            recorder.current = null;
            abort.current = null;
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
      recorder.current = session;
      setRecording("listening");
    } catch {
      if (!active()) return;
      abort.current = null;
      setRecording("idle");
      setError("On-device recording is unavailable. You can type your message below.");
    }
  };

  const stopRecording = () => {
    if (!recorder.current) {
      cancelRecording();
      setRecording("idle");
      return;
    }
    setRecording("stopping");
    recorder.current.stop();
  };

  const send = async () => {
    if (!canSend || submitting.current || closed.current) return;
    const text = draft.trim();
    submitting.current = true;
    setBusy(true);
    setError("");
    cancelPlayback();
    setSpeaking(false);
    setAwaitingReply({ previousId: reply?.id });
    try {
      await onSend(text);
      if (alive.current && !closed.current) setDraft("");
    } catch {
      if (!alive.current || closed.current) return;
      setAwaitingReply(null);
      setError("Couldn’t send. Your message is still here.");
    } finally {
      submitting.current = false;
      if (alive.current && !closed.current) setBusy(false);
    }
  };

  const status = locked
    ? "Subscribe to send messages."
    : disabled
      ? "Loading chat…"
      : !modelConnected
        ? "No model connected"
        : error ||
          (recording === "starting"
            ? "Preparing microphone…"
            : recording === "listening"
              ? "Listening on this device"
              : recording === "stopping"
                ? "Finishing recording…"
                : busy
                  ? "Sending…"
                  : running || awaitingReply
                    ? "Waiting for reply…"
                    : speaking
                      ? "Reading reply"
                      : draft
                        ? "Review, then send"
                        : "Tap the microphone to start");

  return (
    <dialog
      ref={dialog}
      className="composer-voice-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-status`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (event.key !== "Tab") return;
        const controls = [
          ...(dialog.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled), textarea:not(:disabled)",
          ) ?? []),
        ];
        const index = controls.indexOf(document.activeElement as HTMLElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
        }
      }}
    >
      <div className="composer-voice-heading">
        <h2 id={`${id}-title`}>Voice with {botName}</h2>
        <button
          ref={closeButton}
          type="button"
          className="icon-btn composer-voice-close"
          aria-label="Close voice"
          onClick={close}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="m5 5 10 10M15 5 5 15" />
          </svg>
        </button>
      </div>
      <div
        className="composer-voice-orb"
        data-active={recording === "listening" || speaking || undefined}
        aria-hidden="true"
      >
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      <p id={`${id}-status`} role="status" className="composer-voice-state">
        {status}
      </p>
      <textarea
        className="composer-voice-transcript"
        aria-label="Voice message"
        placeholder="Your words appear here…"
        rows={3}
        maxLength={MESSAGE_TEXT_MAX_LENGTH}
        value={draft}
        readOnly={recording !== "idle" || busy}
        onChange={(event) => {
          setDraft(event.target.value.slice(0, MESSAGE_TEXT_MAX_LENGTH));
          setError("");
        }}
      />
      <div className="composer-voice-controls">
        {recording !== "idle" ? (
          <button
            type="button"
            className="btn secondary"
            disabled={recording === "stopping"}
            onClick={stopRecording}
          >
            Stop recording
          </button>
        ) : speaking ? (
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              cancelPlayback();
              setSpeaking(false);
            }}
          >
            Stop playback
          </button>
        ) : (
          <button
            type="button"
            className="btn secondary"
            aria-label="Start recording"
            disabled={!canRecord}
            onClick={() => void startRecording()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="3" width="6" height="12" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" />
            </svg>
            Record
          </button>
        )}
        <button type="button" className="btn" disabled={!canSend} onClick={() => void send()}>
          Send message
        </button>
      </div>
    </dialog>
  );
}
