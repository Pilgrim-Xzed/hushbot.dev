import type { PlanId, PlanTerm, Subscription } from "@hush/contracts";
import { PLAN_CURRENCY, PLANS, termPrice } from "@hush/contracts";
import { createUniqueId, For, mergeProps, Show } from "solid-js";
import { botsLine, computersLine } from "./lib/subscription";

export type PlanPickerProps = {
  value: PlanId;
  term: PlanTerm;
  onChange: (value: PlanId) => void;
  onTermChange: (term: PlanTerm) => void;
  disabled?: boolean;
  /** Existing coverage can be reused without purchasing a different term. */
  termDisabled?: boolean;
  subscription?: Subscription | null;
};

export function formatPlanPrice(price: number): string {
  const digits = Number.isInteger(price) ? 0 : 2;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: PLAN_CURRENCY,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(price);
}

/** A controlled choice only: selecting a row never starts a subscription. */
export function PlanPicker(rawProps: PlanPickerProps) {
  const props = mergeProps({ disabled: false, termDisabled: false, subscription: null }, rawProps);
  const id = createUniqueId();
  const currentId = () =>
    props.subscription?.status === "active" ? props.subscription.planId : null;
  return (
    <div class="plan-selector">
      <fieldset class="pricing-terms">
        <legend class="plan-legend">Plan term</legend>
        <button
          type="button"
          class="pricing-term"
          aria-pressed={props.term === "month"}
          disabled={props.disabled || props.termDisabled}
          onClick={() => props.onTermChange("month")}
        >
          Monthly
        </button>
        <button
          type="button"
          class="pricing-term"
          aria-pressed={props.term === "year"}
          disabled={props.disabled || props.termDisabled}
          onClick={() => props.onTermChange("year")}
        >
          Yearly
        </button>
      </fieldset>
      <fieldset class="plan-picker" disabled={props.disabled}>
        <legend class="plan-legend">Plan</legend>
        <div class="plan-rows">
          <For each={PLANS}>
            {(plan) => {
              const isSelected = () => plan.id === props.value;
              const current = () => plan.id === currentId();
              const price = () => termPrice(plan, props.term);
              const nameId = `${id}-${plan.id}-name`;
              return (
                <div
                  class="plan-row"
                  data-plan={plan.id}
                  data-selected={isSelected() || undefined}
                  data-current={current() || undefined}
                  data-recommended={plan.recommended || undefined}
                >
                  <label class="plan-option">
                    <input
                      type="radio"
                      name={`${id}-plan`}
                      value={plan.id}
                      checked={isSelected()}
                      aria-labelledby={nameId}
                      aria-describedby={`${id}-${plan.id}-includes ${id}-${plan.id}-price`}
                      onChange={() => props.onChange(plan.id)}
                    />
                    <span class="plan-option-body">
                      <span class="plan-check" aria-hidden="true">
                        <Show when={isSelected()}>
                          <svg class="plan-check-icon" viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m4 10 4 4 8-8" />
                          </svg>
                        </Show>
                      </span>
                      <span class="plan-copy">
                        <span class="plan-heading">
                          <span class="plan-stamp" id={nameId}>
                            {plan.name}
                          </span>
                          <Show
                            when={current()}
                            fallback={
                              <Show when={plan.recommended}>
                                <span class="plan-recommended">Recommended</span>
                              </Show>
                            }
                          >
                            <span class="plan-current">Current plan</span>
                          </Show>
                        </span>
                        <span class="plan-includes" id={`${id}-${plan.id}-includes`}>
                          <span>{botsLine(plan)}</span>
                          <span>{computersLine(plan)}</span>
                        </span>
                      </span>
                      <span class="plan-price" id={`${id}-${plan.id}-price`}>
                        <Show
                          when={price() !== null}
                          fallback={<span class="plan-unannounced">Price not announced yet</span>}
                        >
                          <span class="plan-amount">
                            {formatPlanPrice(price() as number)}{" "}
                            <span class="plan-currency">{PLAN_CURRENCY}</span>
                          </span>
                        </Show>
                        <span class="plan-per">
                          {props.term === "month" ? "/ month" : "/ year"}
                        </span>
                      </span>
                    </span>
                  </label>
                </div>
              );
            }}
          </For>
        </div>
      </fieldset>
    </div>
  );
}
