import type { PlanId, PlanTerm, Subscription } from "@hush/contracts";
import { PLAN_CURRENCY, PLANS, termPrice } from "@hush/contracts";
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { EntranceArrow } from "../AuthEntrance";
import { ChoiceBrief } from "../Choice";
import { planBrief } from "../lib/subscription";
import { formatPlanPrice, PlanPicker } from "../PlanPicker";
import { SetupChrome } from "../SetupChrome";

type PricingProps = {
  /** Onboarding offers "Skip for now"; Home offers "Back". */
  from: "onboarding" | "home";
  subscription: Subscription | null;
  /** Resolves once checkout finished (or handed off); a rejection shows the failure line. */
  onSubscribe: (planId: PlanId, term: PlanTerm) => Promise<void>;
  onLeave: () => void;
};

export function Pricing({ from, subscription, onSubscribe, onLeave }: PricingProps) {
  const id = useId();
  const currentId = subscription?.status === "active" ? subscription.planId : null;
  const recommended = PLANS.find((plan) => plan.recommended) ?? PLANS[0];
  const [selected, setSelected] = useState<PlanId>(currentId ?? recommended?.id ?? "classified");
  const [term, setTerm] = useState<PlanTerm>("month");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const main = useRef<HTMLElement>(null);
  const chosen = PLANS.find((plan) => plan.id === selected) ?? PLANS[0];
  const chosenPrice = chosen ? termPrice(chosen, term) : null;
  const action = !chosen
    ? "Subscribe"
    : chosen.id === currentId
      ? `Extend ${chosen.name}`
      : currentId
        ? `Switch to ${chosen.name}`
        : `Subscribe to ${chosen.name}`;

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !chosen) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSubscribe(chosen.id, term);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pricing" data-onboarding={from === "onboarding" || undefined}>
      <SetupChrome
        onBack={onLeave}
        backLabel={from === "onboarding" ? "Skip for now" : "Back"}
        busy={busy}
      />
      <main
        className="pricing-main"
        aria-labelledby={`${id}-title`}
        aria-busy={busy}
        ref={main}
        tabIndex={-1}
      >
        <div className="pricing-content">
          <div className="pricing-intro">
            <h1 id={`${id}-title`}>Choose a plan.</h1>
          </div>
          {subscription?.status === "active" ? (
            <p className="pricing-current-note">
              <span>Current access</span>
              <time dateTime={subscription.currentPeriodEnd}>
                Until{" "}
                {new Intl.DateTimeFormat(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                }).format(new Date(subscription.currentPeriodEnd))}
              </time>
            </p>
          ) : subscription?.status === "expired" ? (
            <p className="pricing-current-note">Your previous plan has expired.</p>
          ) : null}
          <form className="pricing-form" onSubmit={submit}>
            <PlanPicker
              value={selected}
              term={term}
              onChange={setSelected}
              onTermChange={setTerm}
              disabled={busy}
              subscription={subscription}
            />
            <aside className="pricing-checkout" aria-label="Selected plan">
              <div className="pricing-selection-summary" aria-live="polite">
                <strong>
                  {chosen?.name} <span>· {term === "month" ? "Monthly" : "Yearly"}</span>
                </strong>
                <span className="pricing-selection-price">
                  {chosenPrice === null
                    ? "Price not announced yet"
                    : `${formatPlanPrice(chosenPrice)} ${PLAN_CURRENCY} for 1 ${term}`}
                  <span> · No auto-renewal</span>
                </span>
              </div>
              {failed ? (
                <p className="pricing-error" role="alert">
                  Something went wrong.
                </p>
              ) : null}
              <button className="btn pricing-action" type="submit" disabled={busy}>
                <span>{busy ? "Continuing…" : action}</span>
                <EntranceArrow />
              </button>
            </aside>
            {chosen ? (
              <details className="pricing-details">
                <summary>
                  <span>What’s included in {chosen.name}</span>
                  <svg className="pricing-detail-chevron" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m6 8 4 4 4-4" />
                  </svg>
                </summary>
                <ChoiceBrief id={`${id}-brief`} brief={planBrief(chosen)} />
              </details>
            ) : null}
          </form>
        </div>
      </main>
    </div>
  );
}
