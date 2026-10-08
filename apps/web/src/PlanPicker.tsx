import type { PlanId, PlanTerm, Subscription } from "@hush/contracts";
import { PLAN_CURRENCY, PLANS, termPrice } from "@hush/contracts";
import { useId } from "react";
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
export function PlanPicker({
  value,
  term,
  onChange,
  onTermChange,
  disabled = false,
  termDisabled = false,
  subscription = null,
}: PlanPickerProps) {
  const id = useId();
  const currentId = subscription?.status === "active" ? subscription.planId : null;
  return (
    <div className="plan-selector">
      <fieldset className="pricing-terms">
        <legend className="plan-legend">Plan term</legend>
        <button
          type="button"
          className="pricing-term"
          aria-pressed={term === "month"}
          disabled={disabled || termDisabled}
          onClick={() => onTermChange("month")}
        >
          Monthly
        </button>
        <button
          type="button"
          className="pricing-term"
          aria-pressed={term === "year"}
          disabled={disabled || termDisabled}
          onClick={() => onTermChange("year")}
        >
          Yearly
        </button>
      </fieldset>
      <fieldset className="plan-picker" disabled={disabled}>
        <legend className="plan-legend">Plan</legend>
        <div className="plan-rows">
          {PLANS.map((plan) => {
            const isSelected = plan.id === value;
            const current = plan.id === currentId;
            const price = termPrice(plan, term);
            const nameId = `${id}-${plan.id}-name`;
            return (
              <div
                className="plan-row"
                key={plan.id}
                data-plan={plan.id}
                data-selected={isSelected || undefined}
                data-current={current || undefined}
                data-recommended={plan.recommended || undefined}
              >
                <label className="plan-option">
                  <input
                    type="radio"
                    name={`${id}-plan`}
                    value={plan.id}
                    checked={isSelected}
                    aria-labelledby={nameId}
                    aria-describedby={`${id}-${plan.id}-includes ${id}-${plan.id}-price`}
                    onChange={() => onChange(plan.id)}
                  />
                  <span className="plan-option-body">
                    <span className="plan-check" aria-hidden="true">
                      {isSelected ? (
                        <svg className="plan-check-icon" viewBox="0 0 20 20" aria-hidden="true">
                          <path d="m4 10 4 4 8-8" />
                        </svg>
                      ) : null}
                    </span>
                    <span className="plan-copy">
                      <span className="plan-heading">
                        <span className="plan-stamp" id={nameId}>
                          {plan.name}
                        </span>
                        {current ? (
                          <span className="plan-current">Current plan</span>
                        ) : plan.recommended ? (
                          <span className="plan-recommended">Recommended</span>
                        ) : null}
                      </span>
                      <span className="plan-includes" id={`${id}-${plan.id}-includes`}>
                        <span>{botsLine(plan)}</span>
                        <span>{computersLine(plan)}</span>
                      </span>
                    </span>
                    <span className="plan-price" id={`${id}-${plan.id}-price`}>
                      {price === null ? (
                        <span className="plan-unannounced">Price not announced yet</span>
                      ) : (
                        <span className="plan-amount">
                          {formatPlanPrice(price)}{" "}
                          <span className="plan-currency">{PLAN_CURRENCY}</span>
                        </span>
                      )}
                      <span className="plan-per">{term === "month" ? "/ month" : "/ year"}</span>
                    </span>
                  </span>
                </label>
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
