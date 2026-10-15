import type { AppAnswer, AppRequestBlock, ComputerSignInState } from "@hush/contracts";
import { COMPUTER_APPS } from "@hush/contracts";
import { createSignal, createUniqueId, Show } from "solid-js";
import { AppGlyph } from "./ConnectApps";
import type { QuestionState } from "./lib/question";

export type OpenRequestedApp = (messageId: string, blockId: string) => Promise<boolean>;
export type RespondToAppRequest = (
  messageId: string,
  answer: AppAnswer,
  clientNonce: string,
) => Promise<boolean>;

/** Signals survive a message remount; no account or credential information is retained. */
export function createAppRequestState() {
  return {
    opening: createSignal(false),
    opened: createSignal(false),
    openFailed: createSignal(false),
    phase: createSignal<"idle" | "sending" | "sent" | "retry">("idle"),
    pending: createSignal<{ answer: AppAnswer; nonce: string }>(),
  };
}
export type AppRequestState = ReturnType<typeof createAppRequestState>;

type AppRequestCardProps = {
  block: AppRequestBlock;
  state: QuestionState;
  disabled?: boolean;
  computerAvailable?: boolean;
  signIn?: ComputerSignInState | undefined;
  working?: AppRequestState;
  onOpen: () => Promise<boolean>;
  onRespond: (answer: AppAnswer, clientNonce: string) => Promise<boolean>;
};

/** Opening a sign-in page and continuing are explicit actions, never proof of a connection. */
export function AppRequestCard(props: AppRequestCardProps) {
  const titleId = createUniqueId();
  const local = props.working ?? createAppRequestState();
  const [opening, setOpening] = local.opening;
  const [opened, setOpened] = local.opened;
  const [openFailed, setOpenFailed] = local.openFailed;
  const [phase, setPhase] = local.phase;
  const [pending, setPending] = local.pending;
  const app = () => COMPUTER_APPS.find((entry) => entry.id === props.block.appId);
  const name = () => app()?.name ?? props.block.appId;
  const privateSignIn = () => props.signIn?.requestBlockId === props.block.id;
  const wasOpened = () => privateSignIn() || opened();
  const current = () => props.state === "open" && !props.block.response;
  const locked = () => !current() || props.disabled === true || opening() || phase() !== "idle";
  const status = () => {
    if (props.block.response?.action === "continue") return "Access check requested";
    if (props.block.response?.action === "skip") return "Continuing without app";
    if (phase() === "sent") return "Response sent";
    if (props.state === "passed") return "Earlier request";
    if (opening()) return "Opening sign-in…";
    if (privateSignIn()) return "Private sign-in";
    if (opened()) return "Choose Done to check access.";
    return "Access needed";
  };
  const open = async () => {
    if (locked() || props.computerAvailable === false) return;
    setOpening(true);
    setOpenFailed(false);
    try {
      setOpened(await props.onOpen());
    } catch {
      setOpenFailed(true);
    } finally {
      setOpening(false);
    }
  };
  const send = async (attempt: { answer: AppAnswer; nonce: string }) => {
    setPending(attempt);
    setPhase("sending");
    try {
      const sent = await props.onRespond(attempt.answer, attempt.nonce);
      setPhase(sent ? "sent" : "idle");
      if (!sent) {
        setPending(undefined);
        setOpened(false);
      }
    } catch {
      // A lost response may already be saved. Retry only the same decision and nonce.
      setPhase("retry");
    }
  };
  const answer = (action: AppAnswer["action"]) => {
    if (locked()) return;
    void send({ answer: { blockId: props.block.id, action }, nonce: crypto.randomUUID() });
  };

  return (
    <section class="app-request-card" aria-labelledby={titleId} data-state={props.state}>
      <header class="app-request-head">
        <span class="app-request-icon" data-app={props.block.appId}>
          <AppGlyph appId={props.block.appId} />
        </span>
        <div class="app-request-title">
          <h3 id={titleId}>{name()}</h3>
          <p class="app-request-status" role="status">
            {status()}
          </p>
        </div>
      </header>
      <p class="app-request-reason">{props.block.reason}</p>
      <Show when={current() || (phase() === "retry" && !props.block.response)}>
        <footer class="app-request-actions">
          <Show
            when={phase() === "retry"}
            fallback={
              <>
                <Show when={openFailed()}>
                  <p role="alert">Couldn’t open {name()}. Try again.</p>
                </Show>
                <Show when={props.computerAvailable === false}>
                  <p class="app-request-hint">No computer available.</p>
                </Show>
                <div class="app-request-action-row">
                  <button
                    type="button"
                    class={wasOpened() ? "btn quiet" : "btn"}
                    disabled={locked() || props.computerAvailable === false}
                    onClick={() => void open()}
                  >
                    {opening() ? "Opening…" : wasOpened() ? "Open computer" : "Sign in"}
                  </button>
                  <button
                    type="button"
                    class={wasOpened() ? "btn" : "btn quiet"}
                    disabled={locked() || props.computerAvailable === false}
                    onClick={() => answer("continue")}
                  >
                    {wasOpened() ? "Done" : "Already signed in"}
                  </button>
                </div>
                <button
                  type="button"
                  class="text-btn"
                  disabled={locked()}
                  onClick={() => answer("skip")}
                >
                  Continue without app
                </button>
                <Show when={phase() === "sending"}>
                  <span class="app-request-hint" role="status">
                    Sending…
                  </span>
                </Show>
              </>
            }
          >
            <p role="alert">Couldn’t confirm the response.</p>
            <button
              type="button"
              class="btn quiet"
              onClick={() => {
                const attempt = pending();
                if (attempt) void send(attempt);
              }}
            >
              Retry response
            </button>
          </Show>
        </footer>
      </Show>
    </section>
  );
}
