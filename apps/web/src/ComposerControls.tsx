import type { ModelOption, ScheduleEffort } from "@hush/contracts";
import { SCHEDULE_EFFORTS } from "@hush/contracts";
import { createEffect, createSignal, createUniqueId, For, on, Show } from "solid-js";
import type { ComposerSettings } from "./lib/composer-settings";
import { contextLabel, contextPercent, contextShare, selectedModel } from "./lib/composer-settings";
import { createEventListener, createOutsidePointer } from "./lib/solid";

type Choice<T extends string> = { value: T; label: string; hint?: string };

const APPROVAL_CHOICES: readonly Choice<"ask" | "auto">[] = [
  { value: "ask", label: "Ask first", hint: "Waits for you on reviews and questions." },
  {
    value: "auto",
    label: "Auto approve",
    hint: "Decides reviews and questions. Still asks to sign in, publish, send or pay.",
  },
];

const EFFORT_NAMES: Record<ScheduleEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};
const EFFORT_CHOICES = SCHEDULE_EFFORTS.map((value) => ({ value, label: EFFORT_NAMES[value] }));

type ComposerControlsProps = {
  settings: ComposerSettings;
  /** The models the owner may pick, default first. */
  models: readonly ModelOption[];
  /** Tokens in the conversation's context after the latest reply; undefined when unknown. */
  contextTokens?: number;
  onChange: (patch: Partial<ComposerSettings>) => void;
};

/**
 * The quiet row under the field: whether the bot waits for the owner, then
 * the model, effort and how full its context is. Each is remembered per bot.
 */
export function ComposerControls(props: ComposerControlsProps) {
  const model = () => selectedModel(props.settings, props.models);
  const share = () => contextShare(props.contextTokens, model()?.contextWindow);

  return (
    <>
      <ChoiceMenu
        name="Approval"
        class="composer-approval"
        align="start"
        choices={APPROVAL_CHOICES}
        value={props.settings.autoApprove ? "auto" : "ask"}
        onSelect={(value) => props.onChange({ autoApprove: value === "auto" })}
      />
      <div class="composer-controls-end">
        <Show when={props.models.length > 1 ? model() : undefined}>
          {(current) => (
            <ChoiceMenu
              name="Model"
              class="composer-model"
              // A long name is cut short in the row.
              title={current().name}
              align="end"
              choices={props.models.map((option) => ({ value: option.id, label: option.name }))}
              value={current().id}
              onSelect={(value) => props.onChange({ model: value })}
            />
          )}
        </Show>
        <Show when={props.models.length === 1 ? model() : undefined}>
          {(current) => (
            <span class="composer-control composer-model" title={current().name}>
              <span class="sr-only">Model:</span>{" "}
              <span class="composer-control-label">{current().name}</span>
            </span>
          )}
        </Show>
        <ChoiceMenu
          name="Effort"
          class="composer-effort"
          align="end"
          choices={EFFORT_CHOICES}
          value={props.settings.effort}
          onSelect={(value) => props.onChange({ effort: value })}
        />
        <ContextRing share={share()} />
      </div>
    </>
  );
}

function ContextRing(props: { share: number | undefined }) {
  const percent = () => (props.share === undefined ? 0 : contextPercent(props.share));
  const level = () => (percent() >= 95 ? "full" : percent() >= 80 ? "high" : undefined);
  return (
    <span
      class="composer-context"
      role="img"
      aria-label={contextLabel(props.share)}
      title={contextLabel(props.share)}
      data-level={level()}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle class="composer-context-track" cx="8" cy="8" r="6" pathLength="100" />
        <Show when={percent() > 0}>
          <circle
            class="composer-context-used"
            cx="8"
            cy="8"
            r="6"
            pathLength="100"
            stroke-dasharray={`${percent()} 100`}
          />
        </Show>
      </svg>
    </span>
  );
}

type ChoiceMenuProps<T extends string> = {
  /** What the choice sets, read before the current value: "Effort: Medium". */
  name: string;
  choices: readonly Choice<T>[];
  value: T;
  /** Which edge of the trigger the menu lines up with. */
  align: "start" | "end";
  class?: string;
  title?: string;
  onSelect: (value: T) => void;
};

/** A quiet button that opens one radio menu, in the "+" menu's popover. */
function ChoiceMenu<T extends string>(props: ChoiceMenuProps<T>) {
  const [open, setOpen] = createSignal(false);
  const menuId = createUniqueId();
  let root!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  let focusLast = false;

  const current = () => props.choices.find((choice) => choice.value === props.value);
  const items = () =>
    Array.from(menu?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]") ?? []);

  // Opening lands on the current choice, or the last one when opened with ArrowUp.
  createEffect(
    on(open, (isOpen) => {
      if (!isOpen) return;
      const all = items();
      const target = focusLast
        ? all[all.length - 1]
        : (all.find((item) => item.getAttribute("aria-checked") === "true") ?? all[0]);
      target?.focus();
    }),
  );

  const outside = (event: Event) => {
    if (event.target instanceof Node && !root.contains(event.target)) setOpen(false);
  };
  createOutsidePointer(() => root, outside, open);
  createEventListener(document, "focusin", (event) => {
    if (open()) outside(event);
  });

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger.focus();
  };

  return (
    <div class="composer-choice" ref={root}>
      <button
        ref={trigger}
        type="button"
        class={props.class ? `composer-control ${props.class}` : "composer-control"}
        title={props.title}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? menuId : undefined}
        data-value={props.value}
        onClick={() => {
          focusLast = false;
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusLast = event.key === "ArrowUp";
          setOpen(true);
        }}
      >
        <span class="sr-only">{props.name}:</span>{" "}
        <span class="composer-control-label">{current()?.label}</span>
        <svg class="composer-control-chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 10 5 5 5-5" />
        </svg>
      </button>
      <Show when={open()}>
        <div
          id={menuId}
          ref={menu}
          role="menu"
          aria-label={props.name}
          class="composer-add-menu composer-choice-menu"
          data-align={props.align}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close(true);
              return;
            }
            if (event.key === "Tab") {
              close();
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const all = items();
            const index = all.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? all.length - 1
                  : (index + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
            all[next]?.focus();
          }}
        >
          <For each={props.choices}>
            {(choice) => {
              // Named by its label alone; the hint describes it.
              const labelId = createUniqueId();
              const hintId = createUniqueId();
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  tabindex={-1}
                  class="composer-menu-item"
                  aria-checked={choice.value === props.value}
                  aria-labelledby={labelId}
                  aria-describedby={choice.hint ? hintId : undefined}
                  onClick={() => {
                    close(true);
                    if (choice.value !== props.value) props.onSelect(choice.value);
                  }}
                >
                  <span class="composer-choice-text">
                    <span id={labelId}>{choice.label}</span>
                    <Show when={choice.hint}>
                      <span id={hintId} class="composer-choice-hint">
                        {choice.hint}
                      </span>
                    </Show>
                  </span>
                  <svg class="composer-choice-check" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
