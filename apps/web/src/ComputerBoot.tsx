import type { BootProgress } from "@hush/contracts";
import { createEffect, createSignal, createUniqueId, Index, on, onCleanup, Show } from "solid-js";
import type { BootStepState } from "./lib/boot-progress";
import {
  activeStepIndex,
  bootStepStates,
  elapsedSince,
  formatElapsed,
  holdFraction,
} from "./lib/boot-progress";
import { BOOT_STEP_LABELS, COMPUTER_STATE_LABELS } from "./lib/computer-labels";

const TICK_MS = 1_000;

const STEP_MARKS: Record<BootStepState, string> = { done: "✓", active: "•", pending: "○" };

/**
 * A starting computer's boot: a thin bar, the step in progress beside the time
 * since the boot began, then the provider's steps checked off in order. A
 * provider that reports no steps gets a moving bar and the state word alone.
 */
export function ComputerBoot(props: { progress: BootProgress | null }) {
  const labelId = createUniqueId();
  return (
    <Show
      when={props.progress}
      fallback={
        <div class="computer-boot">
          <div
            class="computer-boot-track"
            role="progressbar"
            aria-labelledby={labelId}
            data-indeterminate="true"
          >
            <span class="computer-boot-fill" />
          </div>
          <p class="computer-boot-status">
            <span id={labelId}>{COMPUTER_STATE_LABELS.starting}</span>
          </p>
        </div>
      }
    >
      {(progress) => <ComputerBootSteps progress={progress()} />}
    </Show>
  );
}

function ComputerBootSteps(props: { progress: BootProgress }) {
  const labelId = createUniqueId();
  const [now, setNow] = createSignal(Date.now());
  const [held, setHeld] = createSignal(holdFraction(null, props.progress, now()));

  // One clock drives both the timer and the bar's easing inside a step.
  createEffect(
    on(
      () => props.progress,
      (progress) => {
        const tick = () => {
          const at = Date.now();
          setNow(at);
          setHeld((previous) => holdFraction(previous, progress, at));
        };
        tick();
        const timer = window.setInterval(tick, TICK_MS);
        onCleanup(() => window.clearInterval(timer));
      },
    ),
  );

  const states = () => bootStepStates(props.progress);
  const activeLabel = () => {
    const active = props.progress.steps[activeStepIndex(props.progress)];
    return active ? BOOT_STEP_LABELS[active.id] : COMPUTER_STATE_LABELS.starting;
  };
  const percent = () => held() * 100;
  return (
    <div class="computer-boot">
      <div
        class="computer-boot-track"
        role="progressbar"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent())}
      >
        <span class="computer-boot-fill" style={{ "inline-size": `${percent()}%` }} />
      </div>
      <p class="computer-boot-status">
        <span id={labelId}>{activeLabel()}</span>
        <span class="computer-boot-elapsed">
          {formatElapsed(elapsedSince(props.progress.startedAt, now()))}
        </span>
      </p>
      <ol class="computer-boot-steps">
        {/* Position-keyed: each progress report is a fresh object graph with the
            same positional step ids, so the rows update in place as React's
            key={step.id} did. */}
        <Index each={props.progress.steps}>
          {(step, index) => {
            const state = () => states()[index] ?? "pending";
            return (
              <li data-state={state()} aria-current={state() === "active" ? "step" : undefined}>
                <span class="computer-boot-mark" aria-hidden="true">
                  {STEP_MARKS[state()]}
                </span>
                {BOOT_STEP_LABELS[step().id]}
              </li>
            );
          }}
        </Index>
      </ol>
    </div>
  );
}
