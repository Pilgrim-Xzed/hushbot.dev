import type { Bot, BotComputerType, Me, PlanId, PlanTerm, SystemStatus } from "@hush/contracts";
import {
  BOT_COMPUTER_TYPES,
  BOT_NAME_MAX_LENGTH,
  computerAllowed,
  findPlan,
  lowestPlanWith,
  PLAN_CURRENCY,
  termPrice,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { EntranceArtwork } from "../AuthEntrance";
import { Brand } from "../Brand";
import { COMPUTER_LABELS, computerBrief } from "../lib/bot-identity";
import { rpc } from "../lib/rpc";
import { activePlan, subscriptionRefusal } from "../lib/subscription";
import { formatPlanPrice, PlanPicker } from "../PlanPicker";
import { SetupChrome } from "../SetupChrome";

type QuickSetupProps = {
  me: Me;
  onComplete: (bot: Bot) => void;
  onSubscriptionChange: (subscription: Me["subscription"]) => void;
};

type Phase = "choose" | "subscribing" | "creating";

/** One explicit choice starts the selected plan and bot; retries reuse completed work. */
export function QuickSetup(props: QuickSetupProps) {
  const id = createUniqueId();
  const currentPlan = () => activePlan(props.me);
  const [stage, setStage] = createSignal<"plan" | "bot">("plan");
  const [planId, setPlanId] = createSignal<PlanId>(currentPlan()?.id ?? "classified");
  const [term, setTerm] = createSignal<PlanTerm>(props.me.subscription?.term ?? "month");
  const [computer, setComputer] = createSignal<BotComputerType>(
    currentPlan()?.id === "restricted" ? "cloud" : "confidential",
  );
  const [name, setName] = createSignal("My bot");
  const [system, setSystem] = createSignal<SystemStatus | null>(null);
  const [systemFailed, setSystemFailed] = createSignal(false);
  const [systemAttempt, setSystemAttempt] = createSignal(0);
  const [phase, setPhase] = createSignal<Phase>("choose");
  const [error, setError] = createSignal("");
  const [ambiguous, setAmbiguous] = createSignal(false);
  const [unconfirmed, setUnconfirmed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  /** A creation whose response was lost may have succeeded: lock the choices until resolved. */
  const [mayHaveCreated, setMayHaveCreated] = createSignal(false);
  /** The subscription as last confirmed by the server, ahead of the `me` prop. */
  const [paid, setPaid] = createSignal<Me["subscription"]>(props.me.subscription);
  let inFlight = false;
  let mounted = true;
  let knownBotIds: Set<string> | null = null;
  let completed = false;
  let heading!: HTMLHeadingElement;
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
  const available = () => {
    const status = system();
    return status !== null && status.computers[computer()] !== "none";
  };
  const brief = () =>
    computerBrief(
      computer(),
      system()?.computers.cloud ?? "none",
      system()?.computers.container ?? "none",
    );

  onCleanup(() => {
    mounted = false;
  });

  // Changing screens moves focus to its heading.
  createEffect(
    on(stage, () => {
      heading.focus({ preventScroll: true });
    }),
  );

  // Each attempt explicitly retries the status read.
  createEffect(
    on(systemAttempt, () => {
      let cancelled = false;
      setSystemFailed(false);
      rpc.system.status().then(
        (next) => {
          if (cancelled) return;
          setSystem(next);
          // Without a private model a Confidential bot can't reply: start from Cloud instead.
          if (next.computers.confidential === "none" && next.computers.cloud !== "none") {
            setComputer((current) => (current === "confidential" ? "cloud" : current));
          }
        },
        () => {
          if (!cancelled) setSystemFailed(true);
        },
      );
      onCleanup(() => {
        cancelled = true;
      });
    }),
  );

  const finish = (readyBot: Bot) => {
    if (!mounted || completed) return;
    completed = true;
    props.onComplete(readyBot);
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (inFlight || completed) return;
    if (stage() === "plan") {
      setStage("bot");
      return;
    }
    const status = system();
    if (!name().trim() || !status) return;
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
        setPhase("subscribing");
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
      setPhase("creating");
      const { bots } = await rpc.bots.list();
      if (!mounted) return;
      // If creation succeeded but its response was lost, recover only a newly appeared match.
      const known = knownBotIds;
      const recovered =
        mayHaveCreated() && known
          ? bots.filter(
              (candidate) =>
                !known.has(candidate.id) &&
                !candidate.isWorkspaceAssistant &&
                !candidate.parentBotId &&
                candidate.name === name().trim() &&
                candidate.computerType === computer() &&
                candidate.character === "hush",
            )
          : [];
      if (recovered.length > 1) {
        setAmbiguous(true);
        throw new Error("Ambiguous bot recovery");
      }
      if (mayHaveCreated() && recovered.length === 0) {
        setUnconfirmed(true);
        throw new Error("Creation not confirmed");
      }
      let created = recovered[0];
      if (!knownBotIds) knownBotIds = new Set(bots.map((candidate) => candidate.id));
      if (!created) {
        setMayHaveCreated(true);
        const result = await rpc.bots.create({
          name: name().trim(),
          description: "",
          character: "hush",
          computerType: computer(),
        });
        created = result.bot;
      }
      if (!mounted) return;
      // Creation already requests auto-start. Chat owns status and recovery from here.
      finish(created);
    } catch (failure) {
      if (!mounted) return;
      const refusal = subscriptionRefusal(failure);
      if (
        failure instanceof ORPCError &&
        ["SUBSCRIPTION_REQUIRED", "BAD_REQUEST", "UNAUTHORIZED", "FORBIDDEN"].includes(failure.code)
      )
        setMayHaveCreated(false);
      setError(
        refusal
          ? "Your plan couldn’t be applied. Check your selection and try again."
          : "Couldn’t finish setup. Try again; completed steps will be kept.",
      );
      setPhase("choose");
    } finally {
      inFlight = false;
      if (mounted) setBusy(false);
    }
  };

  const skip = async () => {
    if (inFlight || completed) return;
    inFlight = true;
    setBusy(true);
    setError("");
    try {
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
    <div class="quick-setup" data-stage={stage()}>
      <EntranceArtwork />
      <SetupChrome
        onBack={stage() === "bot" ? () => setStage("plan") : undefined}
        backLabel="Change plan"
        busy={busy() || mayHaveCreated()}
      />
      <main class="quick-setup-main">
        <div class="entrance-identity">
          <Brand />
        </div>
        <div class="quick-setup-intro">
          <div>
            <h1 ref={heading} tabindex={-1}>
              {stage() === "plan" ? "Ready for your first message." : "Set up your bot."}
            </h1>
            <p>
              {stage() === "plan"
                ? "Choose a plan, then set up your bot."
                : "Give it a name and choose where it works."}
            </p>
          </div>
        </div>
        <form onSubmit={submit} aria-label="Finish setup" aria-busy={busy()}>
          <Show
            when={stage() === "plan"}
            fallback={
              <fieldset class="quick-setup-device" disabled={busy() || mayHaveCreated()}>
                <legend>Your bot</legend>
                <label class="quick-setup-name">
                  <span>Name</span>
                  <input
                    class="input"
                    value={name()}
                    maxlength={BOT_NAME_MAX_LENGTH}
                    onInput={(event) => setName(event.currentTarget.value)}
                    required
                  />
                </label>
                <fieldset class="quick-setup-computers">
                  <legend>Computer</legend>
                  <For each={BOT_COMPUTER_TYPES}>
                    {(type) => {
                      const allowed = () => computerAllowed(chosen(), type);
                      const configured = () => {
                        const status = system();
                        return status !== null && status.computers[type] !== "none";
                      };
                      return (
                        <label
                          class="quick-setup-computer-option"
                          data-selected={computer() === type || undefined}
                          data-disabled={!allowed() || undefined}
                        >
                          <input
                            type="radio"
                            name={`${id}-computer`}
                            value={type}
                            checked={computer() === type}
                            disabled={!allowed()}
                            aria-label={COMPUTER_LABELS[type]}
                            aria-describedby={`${id}-${type}-note`}
                            onChange={() => setComputer(type)}
                          />
                          <span class="quick-setup-computer-copy">
                            <strong>{COMPUTER_LABELS[type]}</strong>
                            <span class="quick-setup-computer-hint" id={`${id}-${type}-note`}>
                              {!allowed()
                                ? `${lowestPlanWith(type).name} plan required`
                                : !system()
                                  ? "Checking availability…"
                                  : !configured()
                                    ? "Not configured on this server"
                                    : type === "confidential"
                                      ? "Private model, own cloud computer"
                                      : type === "cloud"
                                        ? "Shared cloud computer"
                                        : "Shared computer on this server"}
                            </span>
                          </span>
                        </label>
                      );
                    }}
                  </For>
                </fieldset>
                <p class="quick-setup-computer-note">{brief().cons.join(" ")}</p>
                <Show when={system() && !available()}>
                  <p class="quick-setup-unavailable">
                    Not configured on this server. You can finish setup, but this computer can’t
                    start yet.
                  </p>
                </Show>
              </fieldset>
            }
          >
            <PlanPicker
              value={planId()}
              term={selectedTerm()}
              termDisabled={covered()}
              subscription={props.me.subscription}
              disabled={busy() || mayHaveCreated()}
              onChange={(next) => {
                setPlanId(next);
                if (!computerAllowed(findPlan(next), computer())) setComputer("cloud");
              }}
              onTermChange={(next) => setTerm(next)}
            />
          </Show>
          <Show when={systemFailed() && stage() === "bot"}>
            <p role="alert">
              Couldn’t check available computers.{" "}
              <button
                type="button"
                class="text-btn"
                onClick={() => setSystemAttempt((attempt) => attempt + 1)}
              >
                Try again
              </button>
            </p>
          </Show>
          <Show when={ambiguous()}>
            <p role="alert">
              More than one matching bot was found.{" "}
              <button type="button" class="text-btn" onClick={() => window.location.reload()}>
                Open workspace
              </button>
            </p>
          </Show>
          <Show when={unconfirmed()}>
            <p role="alert">
              Still checking whether your bot was saved. Check again or open your workspace.{" "}
              <button type="button" class="text-btn" onClick={() => window.location.reload()}>
                Open workspace
              </button>
            </p>
          </Show>
          <Show when={error() && !ambiguous() && !unconfirmed()}>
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
              <button
                type="submit"
                class="btn"
                disabled={
                  busy() || (stage() === "bot" && (ambiguous() || !name().trim() || !system()))
                }
              >
                {stage() === "plan"
                  ? `Continue with ${chosen().name}`
                  : unconfirmed()
                    ? "Check setup"
                    : phase() === "subscribing"
                      ? "Confirming your plan…"
                      : phase() === "creating"
                        ? "Creating your bot…"
                        : covered()
                          ? "Create bot & open chat"
                          : "Subscribe & open chat"}
              </button>
              <button
                type="button"
                class="text-btn"
                aria-describedby={`${id}-subscription-requirement`}
                disabled={busy() || mayHaveCreated()}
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
