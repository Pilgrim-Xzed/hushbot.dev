import type {
  AllowAutopilotInput,
  AutopilotRow,
  AutopilotScope,
  AutopilotView,
} from "@hush/contracts";
import {
  autopilotErrors,
  autopilotScopeName,
  CONSENT_INTRO,
  CONSENT_VERSION,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { ChannelChoice, Choice } from "./lib/autopilot";
import {
  allowEndsOn,
  capChoices,
  consentFor,
  destinationChoice,
  feeChoices,
  holdChoices,
  initialChoice,
  quietChoices,
  quietRange,
  zoneSuffix,
} from "./lib/autopilot";
import { rpc } from "./lib/rpc";
import { createModalDialog } from "./lib/solid";

type AutopilotSheetProps = {
  botId: string;
  view: AutopilotView;
  /** The channels the sheet asks about, in card order. */
  scopes: readonly AutopilotScope[];
  /** "Turn on autopilot", or "X autopilot" from Change or Renew. */
  title: string;
  /** From Change: the channel's live mandate can be turned off here. */
  canTurnOff: boolean;
  now: Date;
  /** The reader's zone, for dates and the quiet range's city. */
  timeZone: string;
  /** The view an Allow or Turn off returned. */
  onView: (view: AutopilotView) => void;
  onClose: () => void;
};

/** Which failure the sheet shows: the server's refusal of the account, or anything else. */
type SheetFailure = "refused" | "failed";

const FAILURE_COPY: Record<SheetFailure, string> = {
  refused: autopilotErrors.MANDATE_REFUSED.message,
  failed: "Couldn’t turn it on. Try again.",
};

/**
 * The consent sheet (A§2.2): per channel, where it posts, how often, how
 * long each waits in Going out and, on X, the fee limit, with the consent
 * lines (CONSENT_VERSION) following every choice as it changes; then quiet
 * hours, and Allow. Allow is the owner's consent: it sends the consent text's
 * version with every mandate. Nothing is kept until Allow lands.
 */
export function AutopilotSheet(props: AutopilotSheetProps) {
  const id = createUniqueId();
  let dialog: HTMLDialogElement | undefined;
  // The view this sheet opened on; a reopened sheet reads it anew.
  const rows = props.scopes.flatMap((scope) => {
    const row = props.view.rows.find((entry) => entry.scope === scope);
    const choice = row ? initialChoice(row) : null;
    return row && choice ? [{ row, choice }] : [];
  });
  const [choices, setChoices] = createStore<Partial<Record<AutopilotScope, ChannelChoice>>>(
    Object.fromEntries(rows.map(({ row, choice }) => [row.scope, choice])),
  );
  const [checked, setChecked] = createStore<Partial<Record<AutopilotScope, boolean>>>(
    Object.fromEntries(rows.map(({ row }) => [row.scope, true])),
  );
  const settings = props.view.settings;
  const [quietFrom, setQuietFrom] = createSignal(settings.quietFrom);
  const [quietTo, setQuietTo] = createSignal(settings.quietTo);
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<SheetFailure | null>(null);
  const single = rows.length === 1;

  createModalDialog(() => dialog, {
    open: () => true,
    // Focus starts on the first choice, never on Allow: consent is never one stray Enter.
    initialFocus: () => dialog?.querySelector<HTMLElement>("input, select"),
    onRequestClose: () => {
      if (!busy()) props.onClose();
    },
  });

  const quiet = createMemo(() =>
    quietRange(quietFrom(), quietTo(), props.timeZone, settings.timeZone),
  );
  const picked = () => rows.filter(({ row }) => checked[row.scope]);
  const canAllow = () => !busy() && picked().length > 0;
  const options = () => ({ timeZone: props.timeZone, now: props.now });
  const destinationOf = (row: AutopilotRow) =>
    row.destinations.find((destination) => destination.id === choices[row.scope]?.destinationId) ??
    row.destinations[0];

  /** A failed call re-enables the pressed button, which lost focus while it was disabled. */
  const refocus = (pressed: Element | null) => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== dialog) return;
    if (pressed instanceof HTMLElement && pressed.isConnected && !pressed.matches(":disabled"))
      pressed.focus();
  };

  const change = (scope: AutopilotScope, patch: Partial<ChannelChoice>) => {
    setChoices(scope, (current) => (current ? { ...current, ...patch } : current));
    setFailure(null);
  };

  const allow = async (event: Event) => {
    event.preventDefault();
    if (!canAllow()) return;
    const mandates = picked().flatMap(({ row }) => {
      const choice = choices[row.scope];
      if (!choice) return [];
      return [
        {
          scope: row.scope,
          destinationId: choice.destinationId,
          cap: choice.cap,
          holdMinutes: choice.holdMinutes,
          ...(row.scope === "x_posts" && choice.feeCapMillicents !== undefined
            ? { feeCapMillicents: choice.feeCapMillicents }
            : {}),
        },
      ];
    });
    const input: AllowAutopilotInput = {
      botId: props.botId,
      mandates,
      consentVersion: CONSENT_VERSION,
      // Quiet hours travel only when the owner moved them.
      ...(quietFrom() !== settings.quietFrom || quietTo() !== settings.quietTo
        ? { quietFrom: quietFrom(), quietTo: quietTo() }
        : {}),
    };
    const pressed = document.activeElement;
    setBusy(true);
    setFailure(null);
    try {
      props.onView(await rpc.autopilot.allow(input));
      props.onClose();
    } catch (error) {
      setFailure(
        error instanceof ORPCError && error.code === "MANDATE_REFUSED" ? "refused" : "failed",
      );
      setBusy(false);
      refocus(pressed);
    }
  };

  const turnOff = async (scope: AutopilotScope) => {
    if (busy()) return;
    const pressed = document.activeElement;
    setBusy(true);
    setFailure(null);
    try {
      props.onView(await rpc.autopilot.turnOff({ botId: props.botId, scope }));
      props.onClose();
    } catch {
      setFailure("failed");
      setBusy(false);
      refocus(pressed);
    }
  };

  return (
    <dialog ref={dialog} class="autopilot-sheet" aria-labelledby={`${id}-title`}>
      <form class="autopilot-sheet-form" aria-busy={busy()} onSubmit={(event) => void allow(event)}>
        <header class="autopilot-sheet-head">
          <h2 id={`${id}-title`}>{props.title}</h2>
        </header>
        <div class="autopilot-sheet-body">
          <p class="autopilot-sheet-intro">{CONSENT_INTRO}</p>
          <For each={rows}>
            {({ row }) => {
              const scope = row.scope;
              const x = scope === "x_posts";
              const choice = () => choices[scope];
              const on = () => checked[scope] === true;
              // "X", or "Articles on" before the blog's name or picker.
              const head = x ? autopilotScopeName(scope) : `${autopilotScopeName(scope)} on`;
              const lines = () => {
                const current = choice();
                const destination = destinationOf(row);
                return current && destination
                  ? consentFor(scope, current, quiet(), destination.name)
                  : [];
              };
              return (
                <fieldset class="autopilot-channel" data-off={on() ? undefined : ""}>
                  <legend class="autopilot-channel-head">
                    <Show
                      when={!single}
                      fallback={<span class="autopilot-channel-name">{head}</span>}
                    >
                      <label class="autopilot-check">
                        <input
                          type="checkbox"
                          checked={on()}
                          disabled={busy()}
                          onChange={(event) => {
                            setChecked(scope, event.currentTarget.checked);
                            setFailure(null);
                          }}
                        />
                        <span class="autopilot-channel-name">{head}</span>
                      </label>
                    </Show>
                    <Show
                      when={row.destinations.length > 1}
                      fallback={
                        <Show when={!x}>
                          <span class="autopilot-channel-name">{destinationOf(row)?.name}</span>
                        </Show>
                      }
                    >
                      <PillSelect
                        label={x ? "X account" : "Blog"}
                        value={choice()?.destinationId ?? ""}
                        options={row.destinations.map(
                          (destination) =>
                            [destination.id, destinationChoice(destination, options())] as const,
                        )}
                        disabled={busy() || !on()}
                        onChange={(value) => change(scope, { destinationId: value })}
                      />
                    </Show>
                  </legend>
                  <div class="autopilot-choices">
                    <PillSelect
                      label="A day"
                      value={String(choice()?.cap ?? "")}
                      options={capChoices(scope).map(asText)}
                      disabled={busy() || !on()}
                      onChange={(value) => change(scope, { cap: Number(value) })}
                    />
                    <PillSelect
                      label="Waits"
                      value={String(choice()?.holdMinutes ?? "")}
                      options={holdChoices(scope).map(asText)}
                      disabled={busy() || !on()}
                      onChange={(value) => change(scope, { holdMinutes: Number(value) })}
                    />
                    <Show when={x}>
                      <PillSelect
                        label="Fees"
                        value={String(choice()?.feeCapMillicents ?? "")}
                        options={feeChoices(scope).map(asText)}
                        disabled={busy() || !on()}
                        onChange={(value) => change(scope, { feeCapMillicents: Number(value) })}
                      />
                    </Show>
                  </div>
                  <ul class="autopilot-lines" aria-live="polite">
                    <For each={lines()}>{(line) => <li>{line}</li>}</For>
                  </ul>
                </fieldset>
              );
            }}
          </For>
          <div class="autopilot-quiet-pick">
            <span id={`${id}-quiet`}>Quiet</span>
            <PillSelect
              label="Quiet from"
              value={String(quietFrom())}
              options={quietChoices(quietFrom()).map(asText)}
              disabled={busy()}
              onChange={(value) => {
                setQuietFrom(Number(value));
                setFailure(null);
              }}
            />
            <span>to</span>
            <PillSelect
              label="Quiet to"
              value={String(quietTo())}
              options={quietChoices(quietTo()).map(asText)}
              disabled={busy()}
              onChange={(value) => {
                setQuietTo(Number(value));
                setFailure(null);
              }}
            />
            <span class="autopilot-quiet-note">
              {quiet() === null
                ? "No quiet hours"
                : zoneSuffix(props.timeZone, settings.timeZone).replace(/^, /, "")}
            </span>
          </div>
          <For each={picked().filter(({ row }) => row.firstPostNeeded)}>
            {({ row }) => (
              <p class="autopilot-sheet-note">
                {row.scope === "x_posts"
                  ? "Your first X post waits for your tap."
                  : "Your first article waits for your tap."}
              </p>
            )}
          </For>
          <p class="autopilot-sheet-note">
            Ends {allowEndsOn(options())}. Pause or turn off any time.
          </p>
        </div>
        <Show when={failure()}>
          {(which) => (
            <p class="autopilot-sheet-error" role="alert">
              {FAILURE_COPY[which()]}
            </p>
          )}
        </Show>
        <footer class="autopilot-sheet-foot">
          <Show when={props.canTurnOff && single ? rows[0]?.row.scope : undefined}>
            {(scope) => (
              <button
                type="button"
                class="text-btn autopilot-turn-off"
                disabled={busy()}
                onClick={() => void turnOff(scope())}
              >
                Turn off {autopilotScopeName(scope())}
              </button>
            )}
          </Show>
          <button type="submit" class="btn" disabled={!canAllow()}>
            Allow
          </button>
          <button type="button" class="btn quiet" disabled={busy()} onClick={() => props.onClose()}>
            Cancel
          </button>
        </footer>
      </form>
    </dialog>
  );
}

const asText = ([value, label]: Choice) => [String(value), label] as const;

type PillSelectProps = {
  /** What the select chooses, for assistive technology; the chosen option is the visible text. */
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  disabled: boolean;
  onChange: (value: string) => void;
};

/** A native select drawn in the composer's pill, its chosen option as the text. */
function PillSelect(props: PillSelectProps) {
  return (
    <span class="autopilot-select">
      <select
        aria-label={props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      >
        <For each={props.options}>{([value, label]) => <option value={value}>{label}</option>}</For>
      </select>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m7 10 5 5 5-5" />
      </svg>
    </span>
  );
}
