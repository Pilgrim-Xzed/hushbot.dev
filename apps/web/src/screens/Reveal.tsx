import { useEffect, useRef, useState } from "react";
import { EntranceArrow, EntranceLock } from "../AuthEntrance";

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

export function Reveal({ accountNumber, failed = false, onRetry, onContinue }: RevealProps) {
  const [revealed, setRevealed] = useState(false);
  const [settledGroups, setSettledGroups] = useState(0);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const ready = Boolean(accountNumber) && revealed && !failed;
  const generating = !ready && !failed;

  useEffect(() => {
    setRevealed(false);
    setSettledGroups(0);
    setCopied(false);
    setError("");
    setNotice("");
    if (!accountNumber) return;
    const finish = () => {
      setRevealed(true);
    };
    if (
      typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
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
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [accountNumber]);

  useEffect(() => {
    if (ready) inputRef.current?.focus();
  }, [ready]);

  return (
    <div className="entrance-reveal" aria-busy={generating || busy}>
      <div className="entrance-heading">
        <h1>Save your account number.</h1>
        <p>Save this number before you continue. You’ll use it to sign in.</p>
      </div>
      <div className="key-backup">
        <div className="entrance-input-label key-label">
          <label htmlFor="generated-account">Account number</label>
          <span className="key-state" role="status">
            {failed ? "" : ready ? "Ready" : "Generating…"}
          </span>
        </div>
        <div className="key-generator" data-generating={generating} data-ready={ready}>
          <input
            ref={inputRef}
            id="generated-account"
            className="input entrance-input key-generated-input"
            type="text"
            readOnly
            autoComplete="off"
            spellCheck={false}
            value={ready ? accountNumber : ""}
            aria-describedby="key-warning"
            onClick={(event) => event.currentTarget.select()}
          />
          {generating ? (
            <div className="key-reels" aria-hidden="true">
              {GROUPS.map((group) => (
                <div className="key-reel" key={group} data-settled={group < settledGroups}>
                  {group < settledGroups ? (
                    <span>{accountNumber?.split("-")[group]}</span>
                  ) : (
                    <span className="key-reel-tape" style={{ animationDelay: `${group * -80}ms` }}>
                      {REEL_NUMBERS.map((digits, index) => (
                        // The fixed reel artwork is decorative, never a candidate credential.
                        // biome-ignore lint/suspicious/noArrayIndexKey: fixed display tape, including its loop seam.
                        <span key={index}>{digits}</span>
                      ))}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : null}
        </div>
        <p id="key-warning" className="entrance-key-warning">
          <EntranceLock />
          <span>Shown once. We can’t recover it for you.</span>
        </p>
      </div>
      {failed ? (
        <>
          <p className="entrance-error" role="alert">
            Couldn’t generate a number. Try again.
          </p>
          <button type="button" className="btn entrance-button" onClick={() => void onRetry?.()}>
            <span>Try again</span>
            <EntranceArrow busy={busy} />
          </button>
        </>
      ) : (
        <>
          <div className="key-save-actions">
            <button
              type="button"
              className="btn quiet key-save-button"
              disabled={!ready || busy}
              onClick={async () => {
                if (!ready || !accountNumber) return;
                setError("");
                try {
                  await navigator.clipboard.writeText(accountNumber);
                  setCopied(true);
                  setNotice("Account number copied.");
                } catch {
                  setError("Copy unavailable. Select the number to copy it.");
                  inputRef.current?.focus();
                  inputRef.current?.select();
                }
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {copied ? (
                  <path d="m5 12 4 4L19 6" />
                ) : (
                  <>
                    <rect x="8" y="8" width="12" height="12" rx="2" />
                    <path d="M15 8V4H4v11h4" />
                  </>
                )}
              </svg>
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="btn quiet key-save-button"
              disabled={!ready || busy}
              onClick={() => {
                if (!ready || !accountNumber) return;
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
          <p className="sr-only" role="status">
            {notice}
          </p>
          {error ? (
            <p className="entrance-error" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="button"
            className="btn entrance-button"
            disabled={!ready || busy}
            onClick={async () => {
              if (!ready || !accountNumber || busy) return;
              setBusy(true);
              setError("");
              try {
                await onContinue();
              } catch {
                setError("Couldn’t connect. Your number is still here.");
              } finally {
                setBusy(false);
              }
            }}
          >
            <span>Continue</span>
            <EntranceArrow busy={busy} />
          </button>
        </>
      )}
    </div>
  );
}
