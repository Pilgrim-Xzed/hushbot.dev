import type { AgentCardType, Bot, CreateAgentCardResult } from "@hush/contracts";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { CardBotAvatars } from "./CardBotAvatars";
import { botArt } from "./lib/bot-identity";
import { rpc } from "./lib/rpc";
import type { WorkspaceCards } from "./lib/workspace-cards";
import { hostedResourceURL, ResourceIcon } from "./resource-ui";

const money = (cents: number) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(cents / 100);
const GATE_COPY: Record<NonNullable<CreateAgentCardResult["gate"]>, string> = {
  kyc_required: "Complete verification with Agentcard before creating a card.",
  insufficient_balance:
    "Your Agentcard balance is too low. Add funds in Agentcard, then try again.",
  deposit_confirming: "Agentcard is confirming your deposit. Try again once it clears.",
  payment_method_required: "Add a payment method with Agentcard to continue.",
  org_funding_required: "Your Agentcard account needs funding before this card can be created.",
  funding_in_progress: "Funding is still in progress. Try again once it completes.",
  approval_required: "Agentcard requires approval before creating this card.",
  unavailable: "Agentcard couldn’t create this card right now. Try again later.",
};

function amountInCents(value: string): number | null {
  if (!/^\d+(?:\.\d{0,2})?$/.test(value.trim())) return null;
  const [whole = "", fraction = ""] = value.trim().split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount >= 100 && amount <= 2_000_000 ? amount : null;
}

type CardReview = {
  botIds: string[];
  amountCents: number;
  type: AgentCardType;
  clientNonce: string;
};
// Retain an uncertain issuance across dialog changes and reloads of this app window.
// This contains only an opaque bot ID, the reviewed limit/type and an idempotency nonce.
const pendingCardRequests = new Map<string, CardReview>();
const pendingCardKey = (botId: string) => `hush.pending-workspace-card.${botId}`;
function getPendingCardRequest(botId: string): CardReview | null {
  const cached = pendingCardRequests.get(botId);
  if (cached) return cached;
  try {
    const stored = JSON.parse(
      sessionStorage.getItem(pendingCardKey(botId)) ?? "null",
    ) as CardReview | null;
    if (
      stored &&
      Array.isArray(stored.botIds) &&
      stored.botIds.length <= 100 &&
      stored.botIds.every((id) => typeof id === "string") &&
      Number.isInteger(stored.amountCents) &&
      stored.amountCents >= 100 &&
      stored.amountCents <= 2_000_000 &&
      (stored.type === "single_use" || stored.type === "multi_use") &&
      typeof stored.clientNonce === "string" &&
      stored.clientNonce.length > 0 &&
      stored.clientNonce.length <= 64
    ) {
      pendingCardRequests.set(botId, stored);
      return stored;
    }
  } catch {
    /* Storage is optional; retain the request in memory when unavailable. */
  }
  return null;
}
function savePendingCardRequest(botId: string, review: CardReview) {
  pendingCardRequests.set(botId, review);
  try {
    sessionStorage.setItem(pendingCardKey(botId), JSON.stringify(review));
  } catch {
    /* Memory fallback. */
  }
}
function clearPendingCardRequest(botId: string) {
  pendingCardRequests.delete(botId);
  try {
    sessionStorage.removeItem(pendingCardKey(botId));
  } catch {
    /* Memory fallback. */
  }
}

export function AgentCardsPanel(props: {
  model: WorkspaceCards;
  bots: readonly Bot[];
  onBusyChange: (busy: boolean) => void;
}) {
  const id = createUniqueId();
  let pending = false;
  // The owner this panel was mounted for; a new owner remounts it.
  const ownerId = props.model.ownerId;
  // The stored request, mirrored so the view follows it (storage is not reactive).
  const [pendingRequest, setPendingRequest] = createSignal(getPendingCardRequest(ownerId));
  const [botIds, setBotIds] = createSignal<string[]>([]);
  const [assigning, setAssigning] = createSignal<{ cardId: string; botIds: string[] } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [setupURL, setSetupURL] = createSignal<string | null>(null);
  const [creating, setCreating] = createSignal(pendingRequest() !== null);
  const [amount, setAmount] = createSignal("25.00");
  const [type, setType] = createSignal<AgentCardType>("single_use");
  const [review, setReview] = createSignal<CardReview | null>(pendingRequest());
  const [result, setResult] = createSignal<CreateAgentCardResult | null>(null);
  const [notice, setNotice] = createSignal("");
  const cents = createMemo(() => amountInCents(amount()));
  const sandbox = () => props.model.status?.mode === "sandbox";
  const status = () => props.model.status;

  const perform = async (action: () => Promise<void>, message: string) => {
    if (pending) return;
    pending = true;
    setBusy(true);
    props.onBusyChange(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch {
      setError(message);
    } finally {
      pending = false;
      props.onBusyChange(false);
      setBusy(false);
    }
  };
  const beginSetup = () =>
    perform(async () => {
      const next = await rpc.agentCards.setup();
      const url = hostedResourceURL(next.url);
      if (!url) throw new Error("Invalid setup link");
      setSetupURL(url);
    }, "Couldn’t prepare setup. Try again.");
  const refresh = () =>
    perform(async () => {
      const next = await props.model.refresh(true);
      if (!next) return;
      if (next.connected) setSetupURL(null);
      else setNotice("Setup is still pending. Complete the steps in Agentcard, then check again.");
    }, "Couldn’t check setup. Try again.");
  const continueSetup = (step: "verification" | "funding") =>
    perform(async () => {
      const next = await rpc.agentCards.continueSetup({ step });
      const url = hostedResourceURL(next.url);
      setSetupURL(url);
      if (!url)
        setNotice(
          next.complete
            ? "This step is complete."
            : "Continue setup in your Agentcard account, then check again.",
        );
    }, "Couldn’t open Agentcard setup. Try again.");
  const issue = () => {
    const reviewed = review();
    if (!reviewed) return;
    savePendingCardRequest(ownerId, reviewed);
    setPendingRequest(reviewed);
    void perform(async () => {
      const next = await rpc.agentCards.create(reviewed);
      setResult(next);
      const card = next.card;
      if (card) {
        clearPendingCardRequest(ownerId);
        setPendingRequest(null);
        props.model.setCards((current) => [
          card,
          ...(current ?? []).filter((known) => known.id !== card.id),
        ]);
        setCreating(false);
        setReview(null);
        setResult(null);
        setNotice(`${card.testMode ? "Test card" : "Card"} ending ${card.last4} created.`);
      }
    }, "The card request could not be confirmed. Retry to check its result using the same request.");
  };
  const assign = () => {
    const saved = assigning();
    if (!saved) return;
    void perform(async () => {
      const selected = [...new Set(saved.botIds)].sort();
      await rpc.agentCards.assign({ cardId: saved.cardId, botIds: selected });
      props.model.setCards(
        (current) =>
          current?.map((card) =>
            card.id === saved.cardId ? { ...card, assignedBotIds: selected } : card,
          ) ?? null,
      );
      setAssigning(null);
    }, "Couldn’t update the card assignment. Try again.");
  };

  const settling = () => {
    const current = status();
    return (
      !current ||
      props.model.preparing ||
      (current.mode === "sandbox" && !current.connected && props.model.loading)
    );
  };
  const actionURL = () => hostedResourceURL(result()?.actionUrl ?? null);
  const botName = (botId: string) => props.bots.find((bot) => bot.id === botId)?.name ?? "Bot";

  return (
    <Switch>
      <Match when={settling()}>
        <div class="resource-empty" role="status">
          <Switch fallback="Loading cards…">
            <Match when={props.model.error}>
              <p>{props.model.error}</p>
              <button type="button" class="btn quiet" onClick={() => void props.model.refresh()}>
                Try again
              </button>
            </Match>
            <Match when={props.model.preparing}>Preparing your test card…</Match>
          </Switch>
        </div>
      </Match>
      <Match when={!status()?.available}>
        <div class="resource-empty">
          <ResourceIcon kind="cards" />
          <h3>Cards for your workspace</h3>
          <p>Agentcard needs to be configured for this workspace.</p>
          <button type="button" class="btn quiet" disabled>
            Not connected
          </button>
        </div>
      </Match>
      <Match when={status()}>
        {(status) => (
          <section class="resource-cards" aria-label="Workspace cards">
            <Show when={sandbox()}>
              <p class="resource-sandbox">
                <span />
                Sandbox · Test cards only. No real payments.
              </p>
            </Show>
            <Show when={props.model.error}>
              <p class="resource-error" role="alert">
                {props.model.error}{" "}
                <button
                  type="button"
                  class="text-btn"
                  disabled={props.model.loading}
                  onClick={() => void props.model.refresh()}
                >
                  Try again
                </button>
              </p>
            </Show>
            <Show when={error()}>
              <p class="resource-error" role="alert">
                {error()}
              </p>
            </Show>
            <Show when={notice()}>
              <p class="resource-notice" role="status">
                {notice()}
              </p>
            </Show>
            <Switch>
              <Match when={!status().connected && sandbox()}>
                <div class="resource-empty">
                  <ResourceIcon kind="cards" />
                  <h3>
                    {props.model.setupPending === "verification"
                      ? "Sandbox verification pending"
                      : props.model.setupPending === "payment"
                        ? "Sandbox payment setup pending"
                        : "Your test card isn’t ready"}
                  </h3>
                  <p>
                    {props.model.setupPending === "verification"
                      ? "Agentcard hasn’t approved sandbox verification yet."
                      : props.model.setupPending === "payment"
                        ? "Agentcard hasn’t completed sandbox payment setup yet."
                        : "Hush couldn’t finish preparing the sandbox card."}
                  </p>
                </div>
              </Match>
              <Match when={!status().connected}>
                <div class="resource-empty">
                  <ResourceIcon kind="cards" />
                  <h3>
                    {status().setupConfigured ? "Connect Agentcard" : "Agentcard setup pending"}
                  </h3>
                  <p>
                    {status().setupConfigured
                      ? "Complete setup with Agentcard to create and assign cards to your bots."
                      : "Hosted setup is not configured for this workspace."}
                  </p>
                  <Switch
                    fallback={
                      <div class="resource-actions">
                        <button
                          type="button"
                          class="btn primary"
                          disabled={busy()}
                          onClick={() => void beginSetup()}
                        >
                          {busy() ? "Preparing…" : "Set up Agentcard"}
                        </button>
                        <Show when={status().onboardingStatus}>
                          <button
                            type="button"
                            class="btn quiet"
                            disabled={busy()}
                            onClick={() => void refresh()}
                          >
                            Check setup
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <Match when={!status().setupConfigured}>
                      <button type="button" class="btn quiet" disabled>
                        Setup unavailable
                      </button>
                    </Match>
                    <Match when={setupURL()}>
                      {(setupURL) => (
                        <div class="resource-setup-actions">
                          <a
                            class="btn primary"
                            href={setupURL()}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Continue on Agentcard ↗
                          </a>
                          <button
                            type="button"
                            class="btn quiet"
                            disabled={busy()}
                            onClick={() => void refresh()}
                          >
                            {busy() ? "Checking…" : "I completed setup"}
                          </button>
                        </div>
                      )}
                    </Match>
                  </Switch>
                </div>
              </Match>
              <Match when={status().connected}>
                <div class="resource-section-heading">
                  <div>
                    <h3>
                      {creating()
                        ? review()
                          ? "Review your card"
                          : "A new workspace card"
                        : "Your cards"}
                    </h3>
                    <p>
                      {creating()
                        ? "Reserves the card limit from your Agentcard balance."
                        : "Shared across the bots you choose. Each card has its own limit."}
                    </p>
                  </div>
                  <Show
                    when={!creating()}
                    fallback={
                      <button
                        type="button"
                        class="text-btn"
                        disabled={busy()}
                        onClick={() => {
                          setCreating(false);
                          setReview(null);
                          setResult(null);
                          setError("");
                        }}
                      >
                        Cancel
                      </button>
                    }
                  >
                    <button
                      type="button"
                      class="btn primary"
                      disabled={busy() || props.model.cards === null}
                      onClick={() => {
                        setCreating(true);
                        setResult(null);
                        setReview(pendingRequest());
                        setError("");
                        setNotice("");
                      }}
                    >
                      {pendingRequest() ? "Review pending request" : "New card"}
                    </button>
                  </Show>
                </div>
                <Switch>
                  <Match when={creating() ? review() : null}>
                    {(review) => (
                      <div class="resource-card-review">
                        <div class="resource-review-card">
                          <ResourceIcon kind="cards" />
                          <span>{sandbox() ? "Test card" : "Agentcard"}</span>
                          <strong>{money(review().amountCents)}</strong>
                          <small>
                            {review().type === "single_use" ? "Single use" : "Multiple use"}
                          </small>
                        </div>
                        <dl>
                          <div>
                            <dt>Assigned bots</dt>
                            <dd>
                              {review().botIds.length
                                ? review().botIds.map(botName).join(", ")
                                : "Workspace only"}
                            </dd>
                          </div>
                          <div>
                            <dt>Card limit</dt>
                            <dd>{money(review().amountCents)} USD</dd>
                          </div>
                          <div>
                            <dt>Usage</dt>
                            <dd>
                              {review().type === "single_use"
                                ? "One approved payment"
                                : "Multiple payments within the limit"}
                            </dd>
                          </div>
                          <div>
                            <dt>Funding</dt>
                            <dd>{sandbox() ? "Sandbox balance" : "Your Agentcard balance"}</dd>
                          </div>
                        </dl>
                        <p class="resource-review-note">
                          {sandbox()
                            ? "Creates a test card. No real funds are used."
                            : `Creating this card reserves ${money(review().amountCents)} from your Agentcard balance. No payment is made to a merchant.`}
                        </p>
                        <Show when={result()?.gate}>
                          {(gate) => (
                            <div class="resource-card-gate" role="status">
                              <p>{GATE_COPY[gate()]}</p>
                              <Show when={actionURL()}>
                                {(actionURL) => (
                                  <a
                                    href={actionURL()}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="btn quiet"
                                  >
                                    Continue on Agentcard ↗
                                  </a>
                                )}
                              </Show>
                              <Show when={result()?.retryAfterSeconds}>
                                {(seconds) => (
                                  <span>Check again in about {seconds()} seconds.</span>
                                )}
                              </Show>
                            </div>
                          )}
                        </Show>
                        <div class="resource-review-actions">
                          <button
                            type="button"
                            class="btn quiet"
                            disabled={busy() || pendingRequest() !== null}
                            onClick={() => {
                              setReview(null);
                              setResult(null);
                              setError("");
                            }}
                          >
                            Edit details
                          </button>
                          <button
                            type="button"
                            class="btn primary"
                            disabled={busy() || props.model.loading}
                            aria-busy={busy()}
                            onClick={issue}
                          >
                            {busy()
                              ? "Creating…"
                              : result()?.gate || error() || pendingRequest()
                                ? "Retry card request"
                                : sandbox()
                                  ? "Create test card"
                                  : "Create card"}
                          </button>
                        </div>
                      </div>
                    )}
                  </Match>
                  <Match when={creating()}>
                    <form
                      class="resource-card-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const amountCents = cents();
                        if (amountCents !== null) {
                          setReview({
                            botIds: [...new Set(botIds())].sort(),
                            amountCents,
                            type: type(),
                            clientNonce: crypto.randomUUID(),
                          });
                          setResult(null);
                          setError("");
                        }
                      }}
                    >
                      <label for={`${id}-amount`}>Card limit (USD)</label>
                      <div class="resource-money-input">
                        <span>$</span>
                        <input
                          id={`${id}-amount`}
                          value={amount()}
                          inputmode="decimal"
                          autocomplete="off"
                          onInput={(event) => setAmount(event.currentTarget.value)}
                          aria-describedby={`${id}-amount-help`}
                        />
                      </div>
                      <span id={`${id}-amount-help`} class="resource-field-hint">
                        $1–$20,000. Two decimal places at most.
                      </span>
                      <fieldset class="resource-card-types">
                        <legend>Card type</legend>
                        <For each={["single_use", "multi_use"] as const}>
                          {(option) => (
                            <label>
                              <input
                                type="radio"
                                name={`${id}-type`}
                                checked={type() === option}
                                onChange={() => setType(option)}
                              />
                              <span>
                                <strong>
                                  {option === "single_use" ? "Single use" : "Multiple use"}
                                </strong>
                                <small>
                                  {option === "single_use"
                                    ? "Closes after one approved payment."
                                    : "Use until the total limit is reached."}
                                </small>
                              </span>
                            </label>
                          )}
                        </For>
                      </fieldset>
                      <CardBotPicker bots={props.bots} selected={botIds()} onChange={setBotIds} />
                      <button type="submit" class="btn primary" disabled={cents() === null}>
                        Review card
                      </button>
                    </form>
                  </Match>
                  <Match when={props.model.cards === null}>
                    <div class="resource-mail-empty" role="status">
                      <Show when={error()} fallback="Loading cards…">
                        <button
                          type="button"
                          class="btn quiet"
                          onClick={() => void props.model.refresh()}
                        >
                          Reload cards
                        </button>
                      </Show>
                    </div>
                  </Match>
                  <Match when={props.model.cards?.length === 0}>
                    <div class="resource-empty resource-empty-small">
                      <ResourceIcon kind="cards" />
                      <h3>No cards yet</h3>
                      <p>Create a card for your workspace, then choose which bots share it.</p>
                    </div>
                  </Match>
                  <Match when={props.model.cards}>
                    {(cards) => (
                      <ul class="resource-card-list">
                        <For each={cards()}>
                          {(card) => (
                            <li>
                              <div class="resource-card-identity">
                                <ResourceIcon kind="cards" />
                                <div>
                                  <strong>
                                    {card.testMode ? "Test card" : "Card"} ···· {card.last4}
                                  </strong>
                                  <span>
                                    {card.type === "single_use"
                                      ? "Single use"
                                      : card.type === "multi_use"
                                        ? "Multiple use"
                                        : "Virtual card"}
                                    {card.expiry ? ` · ${card.expiry}` : ""}
                                  </span>
                                </div>
                                <span class="resource-card-status">
                                  {card.status.replaceAll("_", " ")}
                                </span>
                              </div>
                              <div class="resource-card-balances">
                                <span>
                                  <small>Card limit</small>
                                  <strong>{money(card.limitCents)}</strong>
                                </span>
                                <span>
                                  <small>Remaining</small>
                                  <strong>{money(card.balanceCents)}</strong>
                                </span>
                              </div>
                              <div class="resource-card-assignment">
                                <span class="resource-assigned-bots">
                                  <CardBotAvatars card={card} bots={props.bots} />
                                  <span>
                                    {card.assignedBotIds.length
                                      ? card.assignedBotIds.map(botName).join(", ")
                                      : "Workspace only"}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  class="text-btn"
                                  aria-label={`Assign bots to card ${card.last4}`}
                                  disabled={
                                    busy() || card.status === "closed" || card.status === "closing"
                                  }
                                  onClick={() =>
                                    setAssigning({
                                      cardId: card.id,
                                      botIds: [...card.assignedBotIds],
                                    })
                                  }
                                >
                                  Assign bots
                                </button>
                              </div>
                              <Show when={assigning()?.cardId === card.id ? assigning() : null}>
                                {(assigning) => (
                                  <div class="resource-assignment-editor">
                                    <CardBotPicker
                                      bots={props.bots}
                                      selected={assigning().botIds}
                                      disabled={busy()}
                                      onChange={(next) =>
                                        setAssigning({ cardId: card.id, botIds: next })
                                      }
                                    />
                                    <div class="resource-review-actions">
                                      <button
                                        type="button"
                                        class="btn quiet"
                                        disabled={busy()}
                                        onClick={() => setAssigning(null)}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        class="btn primary"
                                        disabled={busy()}
                                        onClick={assign}
                                      >
                                        {busy() ? "Saving…" : "Save assignment"}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </Show>
                            </li>
                          )}
                        </For>
                      </ul>
                    )}
                  </Match>
                </Switch>
                <Show when={!creating() && !sandbox()}>
                  <details class="resource-account-setup">
                    <summary>Agentcard account</summary>
                    <div class="resource-actions">
                      <button
                        type="button"
                        class="btn quiet"
                        disabled={busy()}
                        onClick={() => void continueSetup("verification")}
                      >
                        Verification
                      </button>
                      <button
                        type="button"
                        class="btn quiet"
                        disabled={busy()}
                        onClick={() => void continueSetup("funding")}
                      >
                        Payment method
                      </button>
                      <button
                        type="button"
                        class="btn quiet"
                        disabled={busy()}
                        onClick={() => void refresh()}
                      >
                        Refresh account
                      </button>
                    </div>
                    <Show when={setupURL()}>
                      {(setupURL) => (
                        <a
                          href={setupURL()}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="resource-hosted-link"
                        >
                          Continue on Agentcard ↗
                        </a>
                      )}
                    </Show>
                  </details>
                </Show>
              </Match>
            </Switch>
          </section>
        )}
      </Match>
    </Switch>
  );
}

function CardBotPicker(props: {
  bots: readonly Bot[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const roots = createMemo(() => props.bots.filter((bot) => !bot.parentBotId));
  return (
    <fieldset class="resource-bot-picker" disabled={props.disabled ?? false}>
      <legend>
        Assign to bots{" "}
        <span>{props.selected.length ? `${props.selected.length} selected` : "Optional"}</span>
      </legend>
      <p>Leave unassigned to keep this card in your workspace.</p>
      <div>
        <For each={roots()}>
          {(bot) => (
            <label data-selected={props.selected.includes(bot.id)}>
              <img src={botArt(bot)} alt="" />
              <span>{bot.name}</span>
              <input
                type="checkbox"
                checked={props.selected.includes(bot.id)}
                onChange={(event) =>
                  props.onChange(
                    event.currentTarget.checked
                      ? [...new Set([...props.selected, bot.id])].sort()
                      : props.selected.filter((id) => id !== bot.id),
                  )
                }
              />
            </label>
          )}
        </For>
      </div>
      <Show when={props.selected.length}>
        <button type="button" class="text-btn" onClick={() => props.onChange([])}>
          Keep workspace only
        </button>
      </Show>
    </fieldset>
  );
}
