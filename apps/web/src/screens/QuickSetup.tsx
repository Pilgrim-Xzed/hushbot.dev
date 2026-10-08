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
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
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
export function QuickSetup({ me, onComplete, onSubscriptionChange }: QuickSetupProps) {
  const id = useId();
  const currentPlan = activePlan(me);
  const [stage, setStage] = useState<"plan" | "bot">("plan");
  const [planId, setPlanId] = useState<PlanId>(currentPlan?.id ?? "classified");
  const [term, setTerm] = useState<PlanTerm>(me.subscription?.term ?? "month");
  const [computer, setComputer] = useState<BotComputerType>(
    currentPlan?.id === "restricted" ? "cloud" : "confidential",
  );
  const [name, setName] = useState("My bot");
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [systemFailed, setSystemFailed] = useState(false);
  const [systemAttempt, setSystemAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>("choose");
  const [error, setError] = useState("");
  const [ambiguous, setAmbiguous] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const knownBotIds = useRef<Set<string> | null>(null);
  const mayHaveCreated = useRef(false);
  const paid = useRef(me.subscription);
  const completed = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const chosen = findPlan(planId);
  const covered =
    currentPlan?.id === planId ||
    (paid.current?.status === "active" && paid.current.planId === planId);
  const selectedTerm = covered ? (paid.current?.term ?? term) : term;
  const selectedPrice = termPrice(chosen, selectedTerm);
  const available = system !== null && system.computers[computer] !== "none";
  const brief = computerBrief(
    computer,
    system?.computers.cloud ?? "none",
    system?.computers.container ?? "none",
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: changing screens moves focus to its heading.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [stage]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt explicitly retries the status read.
  useEffect(() => {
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
    return () => {
      cancelled = true;
    };
  }, [systemAttempt]);

  const finish = (readyBot: Bot) => {
    if (!mounted.current || completed.current) return;
    completed.current = true;
    onComplete(readyBot);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || completed.current) return;
    if (stage === "plan") {
      setStage("bot");
      return;
    }
    if (!name.trim() || !system) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      // Reconcile a checkout response lost in transit before issuing another purchase.
      const refreshed = await rpc.auth.me();
      if (!mounted.current) return;
      if (refreshed.userId !== me.userId) throw new Error("Account changed");
      paid.current = refreshed.subscription;
      onSubscriptionChange(refreshed.subscription);
      if (paid.current?.status !== "active" || paid.current.planId !== planId) {
        setPhase("subscribing");
        const result = await rpc.billing.subscribe({ planId, term });
        if (!mounted.current) return;
        if (result.checkout.status === "redirect") {
          const url = new URL(result.checkout.url);
          if (url.protocol !== "https:" && url.protocol !== "http:")
            throw new Error("Unexpected checkout");
          window.location.assign(url.href);
          return;
        }
        if (result.subscription?.status !== "active" || result.subscription.planId !== planId)
          throw new Error("Plan unavailable");
        paid.current = result.subscription;
        onSubscriptionChange(result.subscription);
      }
      setPhase("creating");
      const { bots } = await rpc.bots.list();
      if (!mounted.current) return;
      // If creation succeeded but its response was lost, recover only a newly appeared match.
      const recovered =
        mayHaveCreated.current && knownBotIds.current
          ? bots.filter(
              (candidate) =>
                !knownBotIds.current?.has(candidate.id) &&
                !candidate.isWorkspaceAssistant &&
                !candidate.parentBotId &&
                candidate.name === name.trim() &&
                candidate.computerType === computer &&
                candidate.character === "hush",
            )
          : [];
      if (recovered.length > 1) {
        setAmbiguous(true);
        throw new Error("Ambiguous bot recovery");
      }
      if (mayHaveCreated.current && recovered.length === 0) {
        setUnconfirmed(true);
        throw new Error("Creation not confirmed");
      }
      let created = recovered[0];
      if (!knownBotIds.current)
        knownBotIds.current = new Set(bots.map((candidate) => candidate.id));
      if (!created) {
        mayHaveCreated.current = true;
        const result = await rpc.bots.create({
          name: name.trim(),
          description: "",
          character: "hush",
          computerType: computer,
        });
        created = result.bot;
      }
      if (!mounted.current) return;
      // Creation already requests auto-start. Chat owns status and recovery from here.
      finish(created);
    } catch (failure) {
      if (!mounted.current) return;
      const refusal = subscriptionRefusal(failure);
      if (
        failure instanceof ORPCError &&
        ["SUBSCRIPTION_REQUIRED", "BAD_REQUEST", "UNAUTHORIZED", "FORBIDDEN"].includes(failure.code)
      )
        mayHaveCreated.current = false;
      setError(
        refusal
          ? "Your plan couldn’t be applied. Check your selection and try again."
          : "Couldn’t finish setup. Try again; completed steps will be kept.",
      );
      setPhase("choose");
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const skip = async () => {
    if (inFlight.current || completed.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await rpc.bots.workspaceAssistant();
      finish(result.bot);
    } catch {
      if (mounted.current) setError("Couldn’t open chat. Try again.");
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="quick-setup" data-stage={stage}>
      <EntranceArtwork />
      <SetupChrome
        onBack={stage === "bot" ? () => setStage("plan") : undefined}
        backLabel="Change plan"
        busy={busy || mayHaveCreated.current}
      />
      <main className="quick-setup-main">
        <div className="entrance-identity">
          <Brand />
        </div>
        <div className="quick-setup-intro">
          <div>
            <h1 ref={heading} tabIndex={-1}>
              {stage === "plan" ? "Ready for your first message." : "Set up your bot."}
            </h1>
            <p>
              {stage === "plan"
                ? "Choose a plan, then set up your bot."
                : "Give it a name and choose where it works."}
            </p>
          </div>
        </div>
        <form onSubmit={submit} aria-label="Finish setup" aria-busy={busy}>
          {stage === "plan" ? (
            <PlanPicker
              value={planId}
              term={selectedTerm}
              termDisabled={covered}
              subscription={me.subscription}
              disabled={busy || mayHaveCreated.current}
              onChange={(next) => {
                setPlanId(next);
                if (!computerAllowed(findPlan(next), computer)) setComputer("cloud");
              }}
              onTermChange={setTerm}
            />
          ) : (
            <fieldset className="quick-setup-device" disabled={busy || mayHaveCreated.current}>
              <legend>Your bot</legend>
              <label className="quick-setup-name">
                <span>Name</span>
                <input
                  className="input"
                  value={name}
                  maxLength={BOT_NAME_MAX_LENGTH}
                  onChange={(event) => setName(event.target.value)}
                  required
                />
              </label>
              <fieldset className="quick-setup-computers">
                <legend>Computer</legend>
                {BOT_COMPUTER_TYPES.map((type) => {
                  const allowed = computerAllowed(chosen, type);
                  const configured = system !== null && system.computers[type] !== "none";
                  return (
                    <label
                      className="quick-setup-computer-option"
                      key={type}
                      data-selected={computer === type || undefined}
                      data-disabled={!allowed || undefined}
                    >
                      <input
                        type="radio"
                        name={`${id}-computer`}
                        value={type}
                        checked={computer === type}
                        disabled={!allowed}
                        aria-label={COMPUTER_LABELS[type]}
                        aria-describedby={`${id}-${type}-note`}
                        onChange={() => setComputer(type)}
                      />
                      <span className="quick-setup-computer-copy">
                        <strong>{COMPUTER_LABELS[type]}</strong>
                        <span className="quick-setup-computer-hint" id={`${id}-${type}-note`}>
                          {!allowed
                            ? `${lowestPlanWith(type).name} plan required`
                            : !system
                              ? "Checking availability…"
                              : !configured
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
                })}
              </fieldset>
              <p className="quick-setup-computer-note">{brief.cons.join(" ")}</p>
              {system && !available ? (
                <p className="quick-setup-unavailable">
                  Not configured on this server. You can finish setup, but this computer can’t start
                  yet.
                </p>
              ) : null}
            </fieldset>
          )}
          {systemFailed && stage === "bot" ? (
            <p role="alert">
              Couldn’t check available computers.{" "}
              <button
                type="button"
                className="text-btn"
                onClick={() => setSystemAttempt((attempt) => attempt + 1)}
              >
                Try again
              </button>
            </p>
          ) : null}
          {ambiguous ? (
            <p role="alert">
              More than one matching bot was found.{" "}
              <button type="button" className="text-btn" onClick={() => window.location.reload()}>
                Open workspace
              </button>
            </p>
          ) : null}
          {unconfirmed ? (
            <p role="alert">
              Still checking whether your bot was saved. Check again or open your workspace.{" "}
              <button type="button" className="text-btn" onClick={() => window.location.reload()}>
                Open workspace
              </button>
            </p>
          ) : null}
          {error && !ambiguous && !unconfirmed ? (
            <p role="alert" className="quick-setup-error text-danger">
              {error}
            </p>
          ) : null}
          <div className="quick-setup-checkout">
            <div className="pricing-selection-summary" aria-live="polite">
              <strong>{chosen.name}</strong>
              <span className="pricing-selection-price">
                {selectedPrice === null
                  ? "Price not announced yet"
                  : `${formatPlanPrice(selectedPrice)} ${PLAN_CURRENCY} for 1 ${selectedTerm}`}
                {covered ? " · Current plan, no new purchase" : null}
                {" · No auto-renewal"}
              </span>
            </div>
            <p className="quick-setup-requirement" id={`${id}-subscription-requirement`}>
              A subscription is required to send messages and start computers.
            </p>
            <div className="quick-setup-actions">
              <button
                type="submit"
                className="btn"
                disabled={busy || (stage === "bot" && (ambiguous || !name.trim() || !system))}
              >
                {stage === "plan"
                  ? `Continue with ${chosen.name}`
                  : unconfirmed
                    ? "Check setup"
                    : phase === "subscribing"
                      ? "Confirming your plan…"
                      : phase === "creating"
                        ? "Creating your bot…"
                        : covered
                          ? "Create bot & open chat"
                          : "Subscribe & open chat"}
              </button>
              <button
                type="button"
                className="text-btn"
                aria-describedby={`${id}-subscription-requirement`}
                disabled={busy || mayHaveCreated.current}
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
