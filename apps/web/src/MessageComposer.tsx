import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerVoiceDialog } from "./ComposerVoiceDialog";
import { startLocalDictation } from "./lib/local-speech";

type MessageComposerProps = {
  botName: string;
  value: string;
  onChange: (value: string) => void;
  modelConnected: boolean;
  running: boolean;
  /** Drafting stays possible, but nothing sends until the chat has loaded. */
  disabled?: boolean;
  /** The team's plan does not cover sending; drafting stays possible. */
  locked?: boolean;
  /** There is an active plan, but it excludes this bot's computer type. */
  planMismatch?: boolean;
  onPlans?: () => void;
  onSend: () => Promise<void>;
  onStop: () => void;
  onSkills?: () => void;
  onConnectApps?: () => void;
  onVoiceSend?: (text: string) => Promise<void>;
  reply?: { id: string; text: string };
};

export function MessageComposer({
  botName,
  value,
  onChange,
  modelConnected,
  running,
  disabled = false,
  locked = false,
  planMismatch = false,
  onPlans,
  onSend,
  onStop,
  onSkills,
  onConnectApps,
  onVoiceSend,
  reply,
}: MessageComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const composing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [dictating, setDictating] = useState(false);
  const [checkingMic, setCheckingMic] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const dictation = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const speechRequest = useRef<AbortController | null>(null);
  const dictationBase = useRef("");
  const latestValue = useRef(value);
  latestValue.current = value;
  const toolsDisabled = disabled || locked || running || busy;
  const textLength = value.trim().length;
  const canSend =
    !disabled &&
    !locked &&
    !running &&
    !busy &&
    !dictating &&
    !checkingMic &&
    modelConnected &&
    textLength > 0 &&
    textLength <= MESSAGE_TEXT_MAX_LENGTH;

  useEffect(() => () => speechRequest.current?.abort(), []);

  useEffect(() => {
    if (!toolsDisabled) return;
    speechRequest.current?.abort();
    speechRequest.current = null;
    dictation.current = null;
    setDictating(false);
    setCheckingMic(false);
  }, [toolsDisabled]);

  const record = async () => {
    if (dictation.current) {
      dictation.current.stop();
      return;
    }
    if (toolsDisabled || speechRequest.current) return;
    const request = new AbortController();
    speechRequest.current = request;
    dictationBase.current = value;
    setCheckingMic(true);
    setNotice("");
    try {
      const session = await startLocalDictation(
        {
          onText: (text) => {
            if (request.signal.aborted) return;
            const next = [dictationBase.current, text].filter(Boolean).join(" ");
            onChange(next.slice(0, MESSAGE_TEXT_MAX_LENGTH));
            if (next.length > MESSAGE_TEXT_MAX_LENGTH) {
              setNotice("Message limit reached. Review your draft.");
              dictation.current?.stop();
            }
          },
          onEnd: () => {
            if (request.signal.aborted) return;
            dictation.current = null;
            speechRequest.current = null;
            setDictating(false);
            setCheckingMic(false);
            inputRef.current?.focus();
          },
          onError: (message) => {
            if (!request.signal.aborted) setNotice(message);
          },
        },
        request.signal,
      );
      if (request.signal.aborted || speechRequest.current !== request) {
        session.cancel();
        return;
      }
      dictation.current = session;
      setCheckingMic(false);
      setDictating(true);
    } catch (error) {
      if (request.signal.aborted) return;
      speechRequest.current = null;
      setCheckingMic(false);
      setNotice(error instanceof Error ? error.message : "Voice input is unavailable.");
    }
  };

  const cancelRecording = () => {
    speechRequest.current?.abort();
    speechRequest.current = null;
    dictation.current = null;
    setDictating(false);
    setCheckingMic(false);
    onChange(dictationBase.current);
    inputRef.current?.focus();
  };

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    resizeInput(input, value);
  }, [value]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const container = input?.parentElement;
    if (!input || !container || typeof ResizeObserver === "undefined") return;
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      // Changing the textarea height also resizes its container. Only width changes
      // can rewrap the draft, so ignore height notifications to avoid a resize loop.
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      resizeInput(input, input.value);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const send = async () => {
    if (!canSend || sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onSend();
    } catch {
      // The draft stays; only the failure line changes.
      setFailed(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <section
      className="message-composer"
      aria-label="Message composer"
      data-running={running || undefined}
      data-locked={locked || undefined}
    >
      <div className="message-composer-field">
        <ComposerAddMenu
          disabled={busy || dictating || checkingMic}
          onSkills={onSkills}
          onConnectApps={onConnectApps}
          onError={setNotice}
          onText={(text) => {
            const next = [latestValue.current, text].filter(Boolean).join("\n\n");
            if (next.length > MESSAGE_TEXT_MAX_LENGTH) {
              setNotice("That file won’t fit. Choose a shorter file or clear your draft.");
              return;
            }
            setNotice("");
            onChange(next);
            inputRef.current?.focus();
          }}
        />
        <textarea
          ref={inputRef}
          className="message-composer-input"
          aria-label={`Message ${botName}`}
          aria-describedby="composer-help composer-status"
          placeholder={`Message ${botName}…`}
          rows={1}
          maxLength={MESSAGE_TEXT_MAX_LENGTH}
          value={value}
          readOnly={dictating || checkingMic}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              composing.current ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            ) {
              return;
            }
            event.preventDefault();
            if (!event.repeat) void send();
          }}
          onChange={(event) => {
            setFailed(false);
            setNotice("");
            onChange(event.target.value);
          }}
        />
        {!running ? (
          <button
            type="button"
            className="composer-tool composer-record"
            aria-label={dictating ? "Stop recording" : "Record voice input"}
            title={dictating ? "Stop recording" : "Dictate a message"}
            aria-pressed={dictating}
            aria-busy={checkingMic}
            disabled={toolsDisabled || checkingMic}
            onClick={() => void record()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {dictating ? (
                <rect x="7" y="7" width="10" height="10" rx="2" />
              ) : (
                <>
                  <rect x="9" y="3" width="6" height="12" rx="3" />
                  <path d="M6 11v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6" />
                </>
              )}
            </svg>
          </button>
        ) : null}
        {running ? (
          <button
            type="button"
            className="btn message-composer-send"
            aria-label="Stop"
            onClick={onStop}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="7" y="7" width="10" height="10" rx="1.5" />
            </svg>
          </button>
        ) : textLength > 0 ? (
          <button
            type="button"
            className="btn message-composer-send"
            aria-label="Send message"
            aria-describedby="composer-status"
            disabled={!canSend}
            onClick={() => void send()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5m-6 6 6-6 6 6" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="btn message-composer-send message-composer-voice"
            aria-label="Start voice chat"
            title="Voice chat"
            disabled={toolsDisabled || !modelConnected || dictating || checkingMic}
            onClick={() => setVoiceOpen(true)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4" />
            </svg>
          </button>
        )}
      </div>
      {dictating || checkingMic || notice ? (
        <div className="composer-feedback" role="status">
          <span>{checkingMic ? "Checking microphone…" : dictating ? "Listening…" : notice}</span>
          {dictating || checkingMic ? (
            <button type="button" className="text-btn" onClick={cancelRecording}>
              Cancel
            </button>
          ) : (
            <button type="button" className="text-btn" onClick={() => setNotice("")}>
              Dismiss
            </button>
          )}
        </div>
      ) : null}
      <span id="composer-help" className="sr-only">
        Enter to send. Shift+Enter for a new line.
      </span>
      <div className="message-composer-note">
        <span
          id="composer-status"
          aria-live="polite"
          className={
            failed && !locked ? "message-composer-status text-danger" : "message-composer-status"
          }
        >
          {locked
            ? planMismatch
              ? "Your plan doesn’t include this computer."
              : "Subscribe to send messages."
            : failed
              ? "Something went wrong."
              : modelConnected
                ? ""
                : "No model connected"}
        </span>
        {locked && onPlans ? (
          <button type="button" className="text-btn message-composer-plans" onClick={onPlans}>
            See plans
          </button>
        ) : null}
      </div>
      {voiceOpen ? (
        <ComposerVoiceDialog
          botName={botName}
          locked={locked}
          disabled={disabled || !onVoiceSend}
          running={running}
          modelConnected={modelConnected}
          onSend={onVoiceSend ?? (async () => {})}
          reply={reply}
          onClose={() => setVoiceOpen(false)}
        />
      ) : null}
    </section>
  );
}

function resizeInput(input: HTMLTextAreaElement, value: string) {
  input.style.height = "40px";
  const contentHeight = value ? input.scrollHeight : 40;
  input.style.height = `${Math.min(140, Math.max(40, contentHeight))}px`;
  input.style.overflowY = contentHeight > 140 ? "auto" : "hidden";
}
