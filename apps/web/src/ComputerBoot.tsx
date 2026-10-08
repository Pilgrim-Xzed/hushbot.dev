import type { BootProgress } from "@hush/contracts";
import { useEffect, useId, useState } from "react";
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
export function ComputerBoot({ progress }: { progress: BootProgress | null }) {
  const labelId = useId();
  if (progress) return <ComputerBootSteps progress={progress} />;
  return (
    <div className="computer-boot">
      <div
        className="computer-boot-track"
        role="progressbar"
        aria-labelledby={labelId}
        data-indeterminate="true"
      >
        <span className="computer-boot-fill" />
      </div>
      <p className="computer-boot-status">
        <span id={labelId}>{COMPUTER_STATE_LABELS.starting}</span>
      </p>
    </div>
  );
}

function ComputerBootSteps({ progress }: { progress: BootProgress }) {
  const labelId = useId();
  const [now, setNow] = useState(() => Date.now());
  const [held, setHeld] = useState(() => holdFraction(null, progress, now));

  // One clock drives both the timer and the bar's easing inside a step.
  useEffect(() => {
    const tick = () => {
      const at = Date.now();
      setNow(at);
      setHeld((previous) => holdFraction(previous, progress, at));
    };
    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [progress]);

  const states = bootStepStates(progress);
  const active = progress.steps[activeStepIndex(progress)];
  const percent = held * 100;
  return (
    <div className="computer-boot">
      <div
        className="computer-boot-track"
        role="progressbar"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
      >
        <span className="computer-boot-fill" style={{ inlineSize: `${percent}%` }} />
      </div>
      <p className="computer-boot-status">
        <span id={labelId}>
          {active ? BOOT_STEP_LABELS[active.id] : COMPUTER_STATE_LABELS.starting}
        </span>
        <span className="computer-boot-elapsed">
          {formatElapsed(elapsedSince(progress.startedAt, now))}
        </span>
      </p>
      <ol className="computer-boot-steps">
        {progress.steps.map((step, index) => {
          const state = states[index] ?? "pending";
          return (
            <li
              key={step.id}
              data-state={state}
              aria-current={state === "active" ? "step" : undefined}
            >
              <span className="computer-boot-mark" aria-hidden="true">
                {STEP_MARKS[state]}
              </span>
              {BOOT_STEP_LABELS[step.id]}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
