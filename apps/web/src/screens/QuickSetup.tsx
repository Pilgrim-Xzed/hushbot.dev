import type { Bot, Me, PlanId, PlanTerm } from "@hush/contracts";
import { findPlan, PLAN_CURRENCY, termPrice } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, onCleanup, Show } from "solid-js";
import { EntranceArtwork } from "../AuthEntrance";
import { Brand } from "../Brand";
import { createEgressLink } from "../lib/desktop";
import { rpc } from "../lib/rpc";
import { activePlan, subscriptionRefusal } from "../lib/subscription";
import { createEgressInitializer } from "../lib/workspace/egress-initializer";
import { formatPlanPrice, PlanPicker } from "../PlanPicker";
import { SetupChrome } from "../SetupChrome";

type QuickSetupProps = {
  me: Me;
  /** With a bot when setup opened one (the workspace assistant); without, a new bot's chat is next. */
  onComplete: (bot?: Bot) => void;
  onSubscriptionChange: (subscription: Me["subscription"]) => void;
};

/** One explicit choice starts the selected plan; the first bot is made in chat. */
export function QuickSetup(props: QuickSetupProps) {
  const id = createUniqueId();
  const initializeEgress = createEgressInitializer({ link: createEgressLink() });
  const currentPlan = () => activePlan(props.me);
  const [planId, setPlanId] = createSignal<PlanId>(currentPlan()?.id ?? "classified");
  const [term, setTerm] = createSignal<PlanTerm>(props.me.subscription?.term ?? "month");
  const [subscribing, setSubscribing] = createSignal(false);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  /** The subscription as last confirmed by the server, ahead of the `me` prop. */
  const [paid, setPaid] = createSignal<Me["subscription"]>(props.me.subscription);
  let inFlight = false;
  let mounted = true;
  let completed = false;
  const chosen = createMemo(() => findPlan(planId()));
  const covered = () => {
    const current = paid();
    return (
      currentPlan()?.id === planId() ||
      (current?.status === "active" && current.planId === planId())
    );
  };
  const selectedTerm = () => (covered() ? (paid()?.term ?? term()) : term());
  const selectedPrice = () => termPrice(chosen(), selectedTerm());

  onCleanup(() => {
    mounted = false;
  });

  const finish = (bot?: Bot) => {
    if (!mounted || completed) return;
    completed = true;
    props.onComplete(bot);
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (inFlight || completed) return;
    inFlight = true;
    setBusy(true);
    setError("");
    try {
      // Reconcile a checkout response lost in transit before issuing another purchase.
      const refreshed = await rpc.auth.me();
      if (!mounted) return;
      if (refreshed.userId !== props.me.userId) throw new Error("Account changed");
      setPaid(refreshed.subscription);
      props.onSubscriptionChange(refreshed.subscription);
      if (paid()?.status !== "active" || paid()?.planId !== planId()) {
        setSubscribing(true);
        const result = await rpc.billing.subscribe({ planId: planId(), term: term() });
        if (!mounted) return;
        if (result.checkout.status === "redirect") {
          const url = new URL(result.checkout.url);
          if (url.protocol !== "https:" && url.protocol !== "http:")
            throw new Error("Unexpected checkout");
          window.location.assign(url.href);
          return;
        }
        if (result.subscription?.status !== "active" || result.subscription.planId !== planId())
          throw new Error("Plan unavailable");
        setPaid(result.subscription);
        props.onSubscriptionChange(result.subscription);
      }
      finish();
    } catch (failure) {
      if (!mounted) return;
      setError(
        subscriptionRefusal(failure)
          ? "Your plan couldn’t be applied. Check your selection and try again."
          : "Couldn’t finish setup. Try again.",
      );
    } finally {
      inFlight = false;
      if (mounted) {
        setBusy(false);
        setSubscribing(false);
      }
    }
  };

  const skip = async () => {
    if (inFlight || completed) return;
    inFlight = true;
    setBusy(true);
    setError("");
    try {
      await initializeEgress();
      if (!mounted) return;
      const result = await rpc.bots.workspaceAssistant();
      finish(result.bot);
    } catch {
      if (mounted) setError("Couldn’t open chat. Try again.");
    } finally {
      inFlight = false;
      if (mounted) setBusy(false);
    }
  };

  return (
    <div class="quick-setup">
      <EntranceArtwork />
      <SetupChrome busy={busy()} />
      <main class="quick-setup-main">
        <div class="entrance-identity">
          <Brand variant="signature" />
        </div>
        <div class="quick-setup-intro">
          <div>
            <h1>Ready for your first message.</h1>
            <p>Choose a plan, then say hello.</p>
          </div>
        </div>
        <form onSubmit={submit} aria-label="Finish setup" aria-busy={busy()}>
          <PlanPicker
            value={planId()}
            term={selectedTerm()}
            termDisabled={covered()}
            subscription={props.me.subscription}
            disabled={busy()}
            onChange={(next) => setPlanId(next)}
            onTermChange={(next) => setTerm(next)}
          />
          <Show when={error()}>
            <p role="alert" class="quick-setup-error text-danger">
              {error()}
            </p>
          </Show>
          <div class="quick-setup-checkout">
            <div class="pricing-selection-summary" aria-live="polite">
              <strong>{chosen().name}</strong>
              <span class="pricing-selection-price">
                {selectedPrice() === null
                  ? "Price not announced yet"
                  : `${formatPlanPrice(selectedPrice() as number)} ${PLAN_CURRENCY} for 1 ${selectedTerm()}`}
                {covered() ? " · Current plan, no new purchase" : null}
                {" · No auto-renewal"}
              </span>
            </div>
            <p class="quick-setup-requirement" id={`${id}-subscription-requirement`}>
              A subscription is required to send messages and start computers.
            </p>
            <div class="quick-setup-actions">
              <button type="submit" class="btn" disabled={busy()}>
                {subscribing()
                  ? "Confirming your plan…"
                  : covered()
                    ? "Open chat"
                    : "Subscribe & open chat"}
              </button>
              <button
                type="button"
                class="text-btn"
                aria-describedby={`${id}-subscription-requirement`}
                disabled={busy()}
                onClick={() => void skip()}
              >
                Set up later
              </button>
            </div>
          </div>
        </form>
      </main>
    </div>
  );
}
