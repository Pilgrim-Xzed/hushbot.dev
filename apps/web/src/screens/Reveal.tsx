import { createEffect, createSignal, Index, mergeProps, on, onCleanup, Show } from "solid-js";
import { EntranceArrow, EntranceLock } from "../AuthEntrance";
import { createMediaQuery } from "../lib/solid";

// A brief mechanical reveal; the backend remains the only number generator.
const REVEAL_DURATION = 1_200;
const GROUPS = [0, 1, 2, 3, 4, 5];
const REEL_NUMBERS = ["0246", "1357", "8024", "9135", "0246"];

type RevealProps = {
  accountNumber?: string;
  failed?: boolean;
  onRetry?: () => Promise<void>;
  onContinue: () => Promise<void>;
};

export function Reveal(rawProps: RevealProps) {
  const props = mergeProps({ failed: false }, rawProps);
  const [revealed, setRevealed] = createSignal(false);
  const [settledGroups, setSettledGroups] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  let input!: HTMLInputElement;
  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  const ready = () => Boolean(props.accountNumber) && revealed() && !props.failed;
  const generating = () => !ready() && !props.failed;

  createEffect(
    on(
      () => props.accountNumber,
      (accountNumber) => {
        setRevealed(false);
        setSettledGroups(0);
        setCopied(false);
        setError("");
        setNotice("");
        if (!accountNumber) return;
        const finish = () => {
          setRevealed(true);
        };
        if (reducedMotion()) {
          finish();
          return;
        }
        const timers = GROUPS.map((group) =>
          window.setTimeout(
            () => {
              setSettledGroups(group + 1);
              if (group === GROUPS.length - 1) finish();
            },
            REVEAL_DURATION - (GROUPS.length - 1 - group) * 120,
          ),
        );
        onCleanup(() => {
          for (const timer of timers) window.clearTimeout(timer);
        });
      },
    ),
  );

  createEffect(
    on(ready, (isReady) => {
      if (isReady) input.focus();
    }),
  );

  return (
    <div class="entrance-reveal" aria-busy={generating() || busy()}>
      <div class="entrance-heading">
        <h1>Save your account number.</h1>
        <p>Save this number before you continue. You’ll use it to sign in.</p>
      </div>
      <div class="key-backup">
        <div class="entrance-input-label key-label">
          <label for="generated-account">Account number</label>
          <span class="key-state" role="status">
            {props.failed ? "" : ready() ? "Ready" : "Generating…"}
          </span>
        </div>
        <div class="key-generator" data-generating={generating()} data-ready={ready()}>
          <input
            ref={input}
            id="generated-account"
            class="input entrance-input key-generated-input"
            type="text"
            readonly
            autocomplete="off"
            spellcheck={false}
            value={ready() ? props.accountNumber : ""}
            aria-describedby="key-warning"
            onClick={(event) => event.currentTarget.select()}
          />
          <Show when={generating()}>
            <div class="key-reels" aria-hidden="true">
              <Index each={GROUPS}>
                {(group) => (
                  <div class="key-reel" data-settled={group() < settledGroups()}>
                    <Show
                      when={group() < settledGroups()}
                      fallback={
                        <span
                          class="key-reel-tape"
                          style={{ "animation-delay": `${group() * -80}ms` }}
                        >
                          {/* The fixed reel artwork is decorative, never a candidate credential. */}
                          <Index each={REEL_NUMBERS}>{(digits) => <span>{digits()}</span>}</Index>
                        </span>
                      }
                    >
                      <span>{props.accountNumber?.split("-")[group()]}</span>
                    </Show>
                  </div>
                )}
              </Index>
            </div>
          </Show>
        </div>
        <p id="key-warning" class="entrance-key-warning">
          <EntranceLock />
          <span>Shown once. We can’t recover it for you.</span>
        </p>
      </div>
      <Show
        when={props.failed}
        fallback={
          <>
            <div class="key-save-actions">
              <button
                type="button"
                class="btn quiet key-save-button"
                disabled={!ready() || busy()}
                onClick={async () => {
                  const accountNumber = props.accountNumber;
                  if (!ready() || !accountNumber) return;
                  setError("");
                  try {
                    await navigator.clipboard.writeText(accountNumber);
                    setCopied(true);
                    setNotice("Account number copied.");
                  } catch {
                    setError("Copy unavailable. Select the number to copy it.");
                    input.focus();
                    input.select();
                  }
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <Show
                    when={copied()}
                    fallback={
                      <>
                        <rect x="8" y="8" width="12" height="12" rx="2" />
                        <path d="M15 8V4H4v11h4" />
                      </>
                    }
                  >
                    <path d="m5 12 4 4L19 6" />
                  </Show>
                </svg>
                {copied() ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                class="btn quiet key-save-button"
                disabled={!ready() || busy()}
                onClick={() => {
                  const accountNumber = props.accountNumber;
                  if (!ready() || !accountNumber) return;
                  setError("");
                  try {
                    const file = new Blob([`${accountNumber}\n`], {
                      type: "text/plain;charset=utf-8",
                    });
                    const url = URL.createObjectURL(file);
                    const link = document.createElement("a");
                    try {
                      link.href = url;
                      link.download = "hush-account.txt";
                      link.hidden = true;
                      document.body.appendChild(link);
                      link.click();
                      setNotice("Download started.");
                    } finally {
                      link.remove();
                      // Let the browser start the download before releasing its in-memory URL.
                      window.setTimeout(() => URL.revokeObjectURL(url), 0);
                    }
                  } catch {
                    setError("Download unavailable. Copy your number instead.");
                  }
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
                </svg>
                Download
              </button>
            </div>
            <p class="sr-only" role="status">
              {notice()}
            </p>
            <Show when={error()}>
              <p class="entrance-error" role="alert">
                {error()}
              </p>
            </Show>
            <button
              type="button"
              class="btn entrance-button"
              disabled={!ready() || busy()}
              onClick={async () => {
                if (!ready() || !props.accountNumber || busy()) return;
                setBusy(true);
                setError("");
                try {
                  await props.onContinue();
                } catch {
                  setError("Couldn’t connect. Your number is still here.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <span>Continue</span>
              <EntranceArrow busy={busy()} />
            </button>
          </>
        }
      >
        <p class="entrance-error" role="alert">
          Couldn’t generate a number. Try again.
        </p>
        <button type="button" class="btn entrance-button" onClick={() => void props.onRetry?.()}>
          <span>Try again</span>
          <EntranceArrow busy={busy()} />
        </button>
      </Show>
    </div>
  );
}
