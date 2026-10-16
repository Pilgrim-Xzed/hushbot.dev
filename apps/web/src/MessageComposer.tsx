import type { ModelOption } from "@hush/contracts";
import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { JSX } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  mergeProps,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import type { ComposerWorkflow } from "./ComposerAddMenu";
import { ComposerAddMenu } from "./ComposerAddMenu";
import { ComposerControls } from "./ComposerControls";
import { ComposerVoiceDialog, SENDING, WAITING_FOR_REPLY } from "./ComposerVoiceDialog";
import type { ComposerSettings } from "./lib/composer-settings";
import { startLocalDictation } from "./lib/local-speech";
import { SendUnsettledError } from "./lib/pending-sends";

/**
 * Where Stop stands for the open run: this window asked and waits (Stop waits too), the server
 * marked the run as stopping (Stop stays pressable: a press is idempotent), or this window's press failed.
 */
export type StopPhase = "requested" | "stopping" | "failed";

type MessageComposerProps = {
  botName: string;
  value: string;
  onChange: (value: string) => void;
  /** What the empty field invites; the bot's name when left out. */
  placeholder?: string;
  modelConnected: boolean;
  running: boolean;
  /** Drafting stays possible, but nothing sends until the chat has loaded. */
  disabled?: boolean;
  /** The team's plan does not cover sending; drafting stays possible. */
  locked?: boolean;
  /** The task is archived: the field reads only, and Restore reopens it. */
  archived?: boolean;
  onRestore?: () => void;
  onPlans?: () => void;
  onSend: () => Promise<void>;
  onStop: () => void;
  stopPhase?: StopPhase;
  /** The bot's send on its way or waiting to retry (nothing else sends meanwhile), or refused with its words back in the field. */
  pending?: {
    phase: "sending" | "unsent" | "refused";
    refusal?: "busy" | "failed";
    retry: () => void;
  };
  onSkills?: () => void;
  onConnectApps?: () => void;
  onSubTask?: () => void;
  subTaskBusy?: boolean;
  /** Ready-made requests offered under Start work in the add menu. */
  workflows?: readonly ComposerWorkflow[];
  onVoiceSend?: (text: string) => Promise<void>;
  reply?: { id: string; text: string };
  /** Company behind the field, such as the bot peeking over it. */
  mascot?: JSX.Element;
  /** This bot's reply settings, offered under the field while it can send. */
  settings?: ComposerSettings;
  onSettings?: (patch: Partial<ComposerSettings>) => void;
  /** The models the owner may pick, default first. */
  models?: readonly ModelOption[];
  /** Tokens in the conversation's context after the latest reply; undefined when unknown. */
  contextTokens?: number;
};

export function MessageComposer(rawProps: MessageComposerProps) {
  const props = mergeProps({ disabled: false, locked: false, archived: false }, rawProps);
  let input!: HTMLTextAreaElement;
  let sending = false;
  let composing = false;
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  // The server refused the send because a reply was already on its way (a
  // second window sent first): the same wait as a run of this window's own.
  const [conflict, setConflict] = createSignal(false);
  createEffect(
    on(
      () => props.running,
      (running) => {
        if (running) setConflict(false);
      },
    ),
  );
  // Restore takes its own button away: focus, left on the page, moves on to the field it reopened.
  let restoring = false;
  createEffect(
    on(
      () => props.archived,
      (archived) => {
        if (archived || !restoring) return;
        restoring = false;
        if (!document.activeElement || document.activeElement === document.body) input.focus();
      },
      { defer: true },
    ),
  );
  const waiting = () => !props.locked && !props.archived && (props.running || conflict());
  const blocked = () => props.pending !== undefined && props.pending.phase !== "refused";
  // In the danger colour only while the line says something failed: it follows the words' order.
  const danger = () =>
    (!props.archived && props.stopPhase === "failed") ||
    (!props.archived &&
      !blocked() &&
      props.pending?.refusal !== "busy" &&
      (failed() || props.pending?.refusal === "failed") &&
      !waiting());
  const [notice, setNotice] = createSignal("");
  const [dictating, setDictating] = createSignal(false);
  const [checkingMic, setCheckingMic] = createSignal(false);
  const [voiceOpen, setVoiceOpen] = createSignal(false);
  let dictation: { stop: () => void; cancel: () => void } | null = null;
  let speechRequest: AbortController | null = null;
  let dictationBase = "";
  // A memo, so the teardown effect below runs when this flips, not on every input to it.
  const toolsDisabled = createMemo(
    () => props.disabled || props.locked || props.archived || props.running || busy(),
  );
  const textLength = () => props.value.trim().length;
  // Choices about replies mean nothing while the plan, an archive or a missing model stops them.
  const settings = () =>
    props.locked || props.archived || !props.modelConnected || !props.onSettings
      ? undefined
      : props.settings;
  const canSend = createMemo(
    () =>
      !props.disabled &&
      !props.locked &&
      !props.archived &&
      !props.running &&
      !blocked() &&
      !busy() &&
      !dictating() &&
      !checkingMic() &&
      props.modelConnected &&
      textLength() > 0 &&
      textLength() <= MESSAGE_TEXT_MAX_LENGTH,
  );

  onCleanup(() => speechRequest?.abort());

  createEffect(() => {
    if (!toolsDisabled()) return;
    speechRequest?.abort();
    speechRequest = null;
    dictation = null;
    setDictating(false);
    setCheckingMic(false);
  });

  const record = async () => {
    if (dictation) {
      dictation.stop();
      return;
    }
    if (toolsDisabled() || speechRequest) return;
    const request = new AbortController();
    speechRequest = request;
    dictationBase = props.value;
    setCheckingMic(true);
    setNotice("");
    try {
      const session = await startLocalDictation(
        {
          onText: (text) => {
            if (request.signal.aborted) return;
            const next = [dictationBase, text].filter(Boolean).join(" ");
            props.onChange(next.slice(0, MESSAGE_TEXT_MAX_LENGTH));
            if (next.length > MESSAGE_TEXT_MAX_LENGTH) {
              setNotice("Message limit reached. Review your draft.");
              dictation?.stop();
            }
          },
          onEnd: () => {
            if (request.signal.aborted) return;
            dictation = null;
            speechRequest = null;
            setDictating(false);
            setCheckingMic(false);
            input.focus();
          },
          onError: (message) => {
            if (!request.signal.aborted) setNotice(message);
          },
        },
        request.signal,
      );
      if (request.signal.aborted || speechRequest !== request) {
        session.cancel();
        return;
      }
      dictation = session;
      setCheckingMic(false);
      setDictating(true);
    } catch (error) {
      if (request.signal.aborted) return;
      speechRequest = null;
      setCheckingMic(false);
      setNotice(error instanceof Error ? error.message : "Voice input is unavailable.");
    }
  };

  const cancelRecording = () => {
    speechRequest?.abort();
    speechRequest = null;
    dictation = null;
    setDictating(false);
    setCheckingMic(false);
    props.onChange(dictationBase);
    input.focus();
  };

  createEffect(
    on(
      () => props.value,
      (value) => resizeInput(input, value),
    ),
  );

  onMount(() => {
    const container = input.parentElement;
    if (!container || typeof ResizeObserver === "undefined") return;
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      // Changing the textarea height also resizes its container. Only width changes
      // can rewrap the draft, so ignore height notifications to avoid a resize loop.
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      resizeInput(input, input.value);
    });
    observer.observe(container);
    onCleanup(() => observer.disconnect());
  });

  const send = async () => {
    if (!canSend() || sending) return;
    sending = true;
    setBusy(true);
    setFailed(false);
    setConflict(false);
    try {
      await props.onSend();
    } catch (error) {
      // The words sit in the pending send; the line under the field says so until it settles.
      if (error instanceof SendUnsettledError) return;
      // The draft stays; only the line under the field changes.
      if (error instanceof ORPCError && (error.code === "CONFLICT" || error.code === "RUN_ACTIVE"))
        setConflict(true);
      else setFailed(true);
    } finally {
      sending = false;
      setBusy(false);
    }
  };

  return (
    <section
      class="message-composer"
      aria-label="Message composer"
      data-running={props.running || undefined}
      data-locked={props.locked || undefined}
      data-archived={props.archived || undefined}
    >
      {props.mascot}
      <div class="message-composer-field">
        <ComposerAddMenu
          disabled={props.archived || busy() || dictating() || checkingMic()}
          onSkills={props.onSkills}
          onConnectApps={props.onConnectApps}
          onSubTask={props.onSubTask}
          subTaskBusy={props.subTaskBusy}
          workflows={props.workflows}
          onError={setNotice}
          onText={(text, source) => {
            // Added after the owner's draft, never in place of it.
            const draft = props.value.trimEnd();
            const next = draft ? `${draft}\n\n${text}` : text;
            if (next.length > MESSAGE_TEXT_MAX_LENGTH) {
              setNotice(
                source === "workflow"
                  ? "That won’t fit. Shorten your draft first."
                  : "That file won’t fit. Choose a shorter file or clear your draft.",
              );
              return;
            }
            setNotice("");
            props.onChange(next);
            input.focus();
          }}
        />
        <textarea
          ref={input}
          class="message-composer-input"
          aria-label={`Message ${props.botName}`}
          aria-describedby="composer-help composer-status"
          placeholder={props.placeholder ?? `Message ${props.botName}…`}
          rows={1}
          maxlength={MESSAGE_TEXT_MAX_LENGTH}
          value={props.value}
          readonly={props.archived || dictating() || checkingMic()}
          onCompositionStart={() => {
            composing = true;
          }}
          onCompositionEnd={() => {
            composing = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              composing ||
              event.isComposing ||
              event.keyCode === 229
            ) {
              return;
            }
            event.preventDefault();
            if (!event.repeat) void send();
          }}
          onInput={(event) => {
            setFailed(false);
            setNotice("");
            props.onChange(event.currentTarget.value);
          }}
        />
        <Show when={!props.running}>
          <button
            type="button"
            class="composer-tool composer-record"
            aria-label={dictating() ? "Stop recording" : "Record voice input"}
            title={dictating() ? "Stop recording" : "Dictate a message"}
            aria-pressed={dictating()}
            aria-busy={checkingMic()}
            disabled={toolsDisabled() || checkingMic()}
            onClick={() => void record()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <Show
                when={dictating()}
                fallback={
                  <>
                    <rect x="9" y="3" width="6" height="12" rx="3" />
                    <path d="M6 11v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6" />
                  </>
                }
              >
                <rect x="7" y="7" width="10" height="10" rx="2" />
              </Show>
            </svg>
          </button>
        </Show>
        <Switch
          fallback={
            <button
              type="button"
              class="btn message-composer-send message-composer-voice"
              aria-label="Start voice chat"
              title="Voice chat"
              disabled={toolsDisabled() || !props.modelConnected || dictating() || checkingMic()}
              onClick={() => setVoiceOpen(true)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4" />
              </svg>
            </button>
          }
        >
          <Match when={props.running}>
            <button
              type="button"
              class="btn message-composer-send"
              aria-label="Stop"
              aria-describedby="composer-status"
              disabled={props.stopPhase === "requested"}
              onClick={() => props.onStop()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="7" y="7" width="10" height="10" rx="1.5" />
              </svg>
            </button>
          </Match>
          <Match when={textLength() > 0}>
            <button
              type="button"
              class="btn message-composer-send"
              aria-label="Send message"
              aria-describedby="composer-status"
              data-motion="lift"
              disabled={!canSend()}
              onClick={() => void send()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5m-6 6 6-6 6 6" />
              </svg>
            </button>
          </Match>
        </Switch>
      </div>
      <Show when={dictating() || checkingMic() || notice()}>
        <div class="composer-feedback" role="status">
          <span>
            {checkingMic() ? "Checking microphone…" : dictating() ? "Listening…" : notice()}
          </span>
          <Show
            when={dictating() || checkingMic()}
            fallback={
              <button type="button" class="text-btn" onClick={() => setNotice("")}>
                Dismiss
              </button>
            }
          >
            <button type="button" class="text-btn" onClick={cancelRecording}>
              Cancel
            </button>
          </Show>
        </div>
      </Show>
      <span id="composer-help" class="sr-only">
        Enter to send. Shift+Enter for a new line.
      </span>
      <div class="message-composer-note" data-controls={settings() ? "" : undefined}>
        {/* The reply row already announces the wait; the line here only shows it. */}
        <span
          id="composer-status"
          aria-live={waiting() && !props.stopPhase ? "off" : "polite"}
          class={danger() ? "message-composer-status text-danger" : "message-composer-status"}
        >
          {props.archived
            ? "Archived."
            : props.locked
              ? "Subscribe to send messages."
              : props.stopPhase === "requested" || props.stopPhase === "stopping"
                ? "Stopping…"
                : props.stopPhase === "failed"
                  ? "Couldn’t stop"
                  : blocked()
                    ? SENDING
                    : props.pending?.refusal === "busy" || waiting()
                      ? WAITING_FOR_REPLY
                      : props.pending?.refusal === "failed" || failed()
                        ? "Something went wrong."
                        : props.modelConnected
                          ? ""
                          : "No model connected"}
        </span>
        <Show when={props.locked && props.onPlans}>
          <button
            type="button"
            class="text-btn message-composer-plans"
            onClick={() => props.onPlans?.()}
          >
            See plans
          </button>
        </Show>
        <Show when={props.archived && props.onRestore}>
          <button
            type="button"
            class="text-btn message-composer-plans"
            onClick={() => {
              restoring = true;
              props.onRestore?.();
            }}
          >
            Restore
          </button>
        </Show>
        <Show when={props.pending?.phase === "unsent" && !props.locked && !props.archived}>
          <button
            type="button"
            class="text-btn"
            onClick={() => {
              props.pending?.retry();
              // The button goes once the send is on its way again; focus stays in the composer.
              input.focus();
            }}
          >
            Retry
          </button>
        </Show>
        <Show when={settings()}>
          {(current) => (
            <ComposerControls
              settings={current()}
              models={props.models ?? []}
              contextTokens={props.contextTokens}
              onChange={(patch) => props.onSettings?.(patch)}
            />
          )}
        </Show>
      </div>
      <Show when={voiceOpen()}>
        <ComposerVoiceDialog
          botName={props.botName}
          locked={props.locked}
          disabled={props.disabled || props.archived || !props.onVoiceSend}
          running={props.running}
          modelConnected={props.modelConnected}
          pending={blocked()}
          onSend={props.onVoiceSend ?? (async () => {})}
          reply={props.reply}
          onClose={() => setVoiceOpen(false)}
        />
      </Show>
    </section>
  );
}

function resizeInput(input: HTMLTextAreaElement, value: string) {
  input.style.height = "40px";
  const contentHeight = value ? input.scrollHeight : 40;
  input.style.height = `${Math.min(140, Math.max(40, contentHeight))}px`;
  input.style.overflowY = contentHeight > 140 ? "auto" : "hidden";
}
