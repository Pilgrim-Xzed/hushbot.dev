import { TEAM_NAME_MAX_LENGTH } from "@hush/contracts";
import { useEffect, useRef, useState } from "react";
import { EntranceArrow } from "../AuthEntrance";
import { suggestTeamNames } from "../lib/team-names";

/** One name in the field, the rest offered beside it. */
const POOL_SIZE = 3;
/** Frames of the roll's scramble; each settles a little more of the new name. */
const ROLL_FRAMES = 8;
const ROLL_FRAME_MS = 32;
const SCRAMBLE = "abcdefghijklmnopqrstuvwxyz";

type TeamSetupProps = {
  /** Resolves once the team exists; a rejection shows the failure line. */
  onCreate: (name: string) => Promise<void>;
  /** Injected for deterministic suggestions in tests. */
  random?: () => number;
};

function shouldAnimate(): boolean {
  return (
    typeof matchMedia === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Letters still rolling keep their case and spaces, so the name never jumps in width much. */
function scramble(text: string, random: () => number): string {
  return text.replace(/[a-z]/gi, (char) => {
    const letter = SCRAMBLE.charAt(Math.floor(random() * SCRAMBLE.length));
    return char === char.toUpperCase() ? letter.toUpperCase() : letter;
  });
}

export function TeamSetup({ onCreate, random = Math.random }: TeamSetupProps) {
  const [pool, setPool] = useState(() => suggestTeamNames(POOL_SIZE, random));
  const [name, setName] = useState(() => pool[0] ?? "");
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Bumped to select the whole name once React has committed the new value. */
  const [selectRequest, setSelectRequest] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rollTimer = useRef(0);
  const trimmed = name.trim();
  // The field holds one suggestion; the other two stay one tap away, so nothing is lost.
  const alternatives = pool.filter((suggestion) => suggestion !== trimmed).slice(0, 2);

  /** Focus with the whole name selected: Enter accepts it, typing replaces it. */
  const selectName = () => setSelectRequest((request) => request + 1);

  // Runs after the commit, so a re-rendered value cannot collapse the selection.
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectRequest is the trigger.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [selectRequest]);

  useEffect(() => () => window.clearInterval(rollTimer.current), []);

  const roll = () => {
    const next = suggestTeamNames(POOL_SIZE, random, pool);
    const target = next[0] ?? "";
    setPool(next);
    setFailed(false);
    window.clearInterval(rollTimer.current);
    if (!shouldAnimate()) {
      setName(target);
      selectName();
      return;
    }
    let frame = 0;
    setRolling(true);
    rollTimer.current = window.setInterval(() => {
      frame += 1;
      const settled = Math.ceil((target.length * frame) / ROLL_FRAMES);
      if (frame < ROLL_FRAMES) {
        setName(target.slice(0, settled) + scramble(target.slice(settled), Math.random));
        return;
      }
      window.clearInterval(rollTimer.current);
      setName(target);
      setRolling(false);
      selectName();
    }, ROLL_FRAME_MS);
  };

  return (
    <form
      className="entrance-login entrance-team"
      aria-busy={busy}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || rolling || !trimmed) return;
        setBusy(true);
        setFailed(false);
        try {
          await onCreate(trimmed);
        } catch {
          setFailed(true);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="entrance-heading">
        <h1>Name your workspace.</h1>
        <p>You can change this later.</p>
      </div>
      <div className="team-setup-fields">
        <div className="entrance-input-label">
          <label htmlFor="team-name">Workspace name</label>
        </div>
        <div className="entrance-input-wrap">
          <input
            ref={inputRef}
            id="team-name"
            className="input entrance-input"
            autoComplete="off"
            spellCheck={false}
            maxLength={TEAM_NAME_MAX_LENGTH}
            aria-invalid={failed}
            aria-describedby={failed ? "team-error" : undefined}
            readOnly={busy || rolling}
            value={name}
            onChange={(event) => {
              setFailed(false);
              setName(event.target.value);
            }}
          />
          <button
            type="button"
            className="icon-btn entrance-visibility team-roll"
            aria-label="Another name"
            aria-controls="team-name"
            data-rolling={rolling || undefined}
            disabled={busy || rolling}
            onClick={roll}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="3.5" />
              <path d="M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01" />
            </svg>
          </button>
        </div>
        {alternatives.length > 0 ? (
          <div className="team-suggestions">
            {alternatives.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="chip team-suggestion"
                disabled={busy || rolling}
                onClick={() => {
                  setFailed(false);
                  setName(suggestion);
                  selectName();
                }}
              >
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}
        {failed ? (
          <p id="team-error" className="entrance-error" role="alert">
            Something went wrong.
          </p>
        ) : null}
        <button
          type="submit"
          className="btn entrance-button"
          disabled={busy || rolling || !trimmed}
        >
          <span>Create workspace</span>
          <EntranceArrow busy={busy} />
        </button>
      </div>
    </form>
  );
}
