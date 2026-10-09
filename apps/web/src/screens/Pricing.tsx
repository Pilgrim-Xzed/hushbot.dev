import type { PlanId, PlanTerm, Subscription } from "@hush/contracts";
import { PLAN_CURRENCY, PLANS, termPrice } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, Match, onMount, Show, Switch } from "solid-js";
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

export function Pricing(props: PricingProps) {
  const id = createUniqueId();
  const currentId = () =>
    props.subscription?.status === "active" ? props.subscription.planId : null;
  const recommended = PLANS.find((plan) => plan.recommended) ?? PLANS[0];
  const [selected, setSelected] = createSignal<PlanId>(
    currentId() ?? recommended?.id ?? "classified",
  );
  const [term, setTerm] = createSignal<PlanTerm>("month");
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let main!: HTMLElement;
  const chosen = createMemo(() => PLANS.find((plan) => plan.id === selected()) ?? PLANS[0]);
  const chosenPrice = () => {
    const plan = chosen();
    return plan ? termPrice(plan, term()) : null;
  };
  const action = () => {
    const plan = chosen();
    return !plan
      ? "Subscribe"
      : plan.id === currentId()
        ? `Extend ${plan.name}`
        : currentId()
          ? `Switch to ${plan.name}`
          : `Subscribe to ${plan.name}`;
  };

  onMount(() => {
    main.focus({ preventScroll: true });
  });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const plan = chosen();
    if (busy() || !plan) return;
    setBusy(true);
    setFailed(false);
    try {
      await props.onSubscribe(plan.id, term());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="pricing" data-onboarding={props.from === "onboarding" || undefined}>
      <SetupChrome
        onBack={() => props.onLeave()}
        backLabel={props.from === "onboarding" ? "Skip for now" : "Back"}
        busy={busy()}
      />
      <main
        class="pricing-main"
        aria-labelledby={`${id}-title`}
        aria-busy={busy()}
        ref={main}
        tabindex={-1}
      >
        <div class="pricing-content">
          <div class="pricing-intro">
            <h1 id={`${id}-title`}>Choose a plan.</h1>
          </div>
          <Switch>
            <Match when={props.subscription?.status === "active" ? props.subscription : null}>
              {(subscription) => (
                <p class="pricing-current-note">
                  <span>Current access</span>
                  <time datetime={subscription().currentPeriodEnd}>
                    Until{" "}
                    {new Intl.DateTimeFormat(undefined, {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    }).format(new Date(subscription().currentPeriodEnd))}
                  </time>
                </p>
              )}
            </Match>
            <Match when={props.subscription?.status === "expired"}>
              <p class="pricing-current-note">Your previous plan has expired.</p>
            </Match>
          </Switch>
          <form class="pricing-form" onSubmit={submit}>
            <PlanPicker
              value={selected()}
              term={term()}
              onChange={(next) => setSelected(next)}
              onTermChange={(next) => setTerm(next)}
              disabled={busy()}
              subscription={props.subscription}
            />
            <aside class="pricing-checkout" aria-label="Selected plan">
              <div class="pricing-selection-summary" aria-live="polite">
                <strong>
                  {chosen()?.name} <span>· {term() === "month" ? "Monthly" : "Yearly"}</span>
                </strong>
                <span class="pricing-selection-price">
                  {chosenPrice() === null
                    ? "Price not announced yet"
                    : `${formatPlanPrice(chosenPrice() as number)} ${PLAN_CURRENCY} for 1 ${term()}`}
                  <span> · No auto-renewal</span>
                </span>
              </div>
              <Show when={failed()}>
                <p class="pricing-error" role="alert">
                  Something went wrong.
                </p>
              </Show>
              <button class="btn pricing-action" type="submit" disabled={busy()}>
                <span>{busy() ? "Continuing…" : action()}</span>
                <EntranceArrow />
              </button>
            </aside>
            <Show when={chosen()}>
              {(plan) => (
                <details class="pricing-details">
                  <summary>
                    <span>What’s included in {plan().name}</span>
                    <svg class="pricing-detail-chevron" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m6 8 4 4 4-4" />
                    </svg>
                  </summary>
                  <ChoiceBrief id={`${id}-brief`} brief={planBrief(plan())} />
                </details>
              )}
            </Show>
          </form>
        </div>
      </main>
    </div>
  );
}
