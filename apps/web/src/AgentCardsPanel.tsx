import type { AgentCardType, Bot, CreateAgentCardResult } from "@hush/contracts";
import { useEffect, useId, useRef, useState } from "react";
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

export function AgentCardsPanel({
  model,
  bots,
  onBusyChange,
}: {
  model: WorkspaceCards;
  bots: readonly Bot[];
  onBusyChange: (busy: boolean) => void;
}) {
  const id = useId();
  const alive = useRef(true);
  const pending = useRef(false);
  const { status, cards, setCards, ownerId } = model;
  const [botIds, setBotIds] = useState<string[]>([]);
  const [assigning, setAssigning] = useState<{ cardId: string; botIds: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [setupURL, setSetupURL] = useState<string | null>(null);
  const [creating, setCreating] = useState(() => getPendingCardRequest(ownerId) !== null);
  const [amount, setAmount] = useState("25.00");
  const [type, setType] = useState<AgentCardType>("single_use");
  const [review, setReview] = useState<CardReview | null>(() => getPendingCardRequest(ownerId));
  const [result, setResult] = useState<CreateAgentCardResult | null>(null);
  const [notice, setNotice] = useState("");
  const cents = amountInCents(amount);
  const sandbox = status?.mode === "sandbox";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const perform = async (action: () => Promise<void>, message: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    onBusyChange(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch {
      if (alive.current) setError(message);
    } finally {
      pending.current = false;
      onBusyChange(false);
      if (alive.current) setBusy(false);
    }
  };
  const beginSetup = () =>
    perform(async () => {
      const next = await rpc.agentCards.setup();
      if (!alive.current) return;
      const url = hostedResourceURL(next.url);
      if (!url) throw new Error("Invalid setup link");
      setSetupURL(url);
    }, "Couldn’t prepare setup. Try again.");
  const refresh = () =>
    perform(async () => {
      const next = await model.refresh(true);
      if (!alive.current || !next) return;
      if (next.connected) setSetupURL(null);
      else setNotice("Setup is still pending. Complete the steps in Agentcard, then check again.");
    }, "Couldn’t check setup. Try again.");
  const continueSetup = (step: "verification" | "funding") =>
    perform(async () => {
      const next = await rpc.agentCards.continueSetup({ step });
      if (!alive.current) return;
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
    if (!review) return;
    savePendingCardRequest(ownerId, review);
    void perform(async () => {
      const next = await rpc.agentCards.create(review);
      if (!alive.current) return;
      setResult(next);
      if (next.card) {
        clearPendingCardRequest(ownerId);
        setCards((current) => [
          next.card!,
          ...(current ?? []).filter((card) => card.id !== next.card?.id),
        ]);
        setCreating(false);
        setReview(null);
        setResult(null);
        setNotice(
          `${next.card.testMode ? "Test card" : "Card"} ending ${next.card.last4} created.`,
        );
      }
    }, "The card request could not be confirmed. Retry to check its result using the same request.");
  };
  const assign = () => {
    if (!assigning) return;
    const saved = assigning;
    void perform(async () => {
      const selected = [...new Set(saved.botIds)].sort();
      await rpc.agentCards.assign({ cardId: saved.cardId, botIds: selected });
      if (alive.current) {
        setCards(
          (current) =>
            current?.map((card) =>
              card.id === saved.cardId ? { ...card, assignedBotIds: selected } : card,
            ) ?? null,
        );
        setAssigning(null);
      }
    }, "Couldn’t update the card assignment. Try again.");
  };

  if (
    !status ||
    model.preparing ||
    (status.mode === "sandbox" && !status.connected && model.loading)
  )
    return (
      <div className="resource-empty" role="status">
        {model.error ? (
          <>
            <p>{model.error}</p>
            <button type="button" className="btn quiet" onClick={() => void model.refresh()}>
              Try again
            </button>
          </>
        ) : model.preparing ? (
          "Preparing your test card…"
        ) : (
          "Loading cards…"
        )}
      </div>
    );
  if (!status.available)
    return (
      <div className="resource-empty">
        <ResourceIcon kind="cards" />
        <h3>Cards for your workspace</h3>
        <p>Agentcard needs to be configured for this workspace.</p>
        <button type="button" className="btn quiet" disabled>
          Not connected
        </button>
      </div>
    );
  const actionURL = hostedResourceURL(result?.actionUrl ?? null);
  return (
    <section className="resource-cards" aria-label="Workspace cards">
      {sandbox ? (
        <p className="resource-sandbox">
          <span />
          Sandbox · Test cards only. No real payments.
        </p>
      ) : null}
      {model.error ? (
        <p className="resource-error" role="alert">
          {model.error}{" "}
          <button
            type="button"
            className="text-btn"
            disabled={model.loading}
            onClick={() => void model.refresh()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {error ? (
        <p className="resource-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="resource-notice" role="status">
          {notice}
        </p>
      ) : null}
      {!status.connected && sandbox ? (
        <div className="resource-empty">
          <ResourceIcon kind="cards" />
          <h3>
            {model.setupPending === "verification"
              ? "Sandbox verification pending"
              : model.setupPending === "payment"
                ? "Sandbox payment setup pending"
                : "Your test card isn’t ready"}
          </h3>
          <p>
            {model.setupPending === "verification"
              ? "Agentcard hasn’t approved sandbox verification yet."
              : model.setupPending === "payment"
                ? "Agentcard hasn’t completed sandbox payment setup yet."
                : "Hush couldn’t finish preparing the sandbox card."}
          </p>
        </div>
      ) : !status.connected ? (
        <div className="resource-empty">
          <ResourceIcon kind="cards" />
          <h3>{status.setupConfigured ? "Connect Agentcard" : "Agentcard setup pending"}</h3>
          <p>
            {status.setupConfigured
              ? "Complete setup with Agentcard to create and assign cards to your bots."
              : "Hosted setup is not configured for this workspace."}
          </p>
          {!status.setupConfigured ? (
            <button type="button" className="btn quiet" disabled>
              Setup unavailable
            </button>
          ) : setupURL ? (
            <div className="resource-setup-actions">
              <a className="btn primary" href={setupURL} target="_blank" rel="noopener noreferrer">
                Continue on Agentcard ↗
              </a>
              <button
                type="button"
                className="btn quiet"
                disabled={busy}
                onClick={() => void refresh()}
              >
                {busy ? "Checking…" : "I completed setup"}
              </button>
            </div>
          ) : (
            <div className="resource-actions">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void beginSetup()}
              >
                {busy ? "Preparing…" : "Set up Agentcard"}
              </button>
              {status.onboardingStatus ? (
                <button
                  type="button"
                  className="btn quiet"
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  Check setup
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="resource-section-heading">
            <div>
              <h3>
                {creating ? (review ? "Review your card" : "A new workspace card") : "Your cards"}
              </h3>
              <p>
                {creating
                  ? "Reserves the card limit from your Agentcard balance."
                  : "Shared across the bots you choose. Each card has its own limit."}
              </p>
            </div>
            {!creating ? (
              <button
                type="button"
                className="btn primary"
                disabled={busy || cards === null}
                onClick={() => {
                  setCreating(true);
                  setResult(null);
                  setReview(getPendingCardRequest(ownerId));
                  setError("");
                  setNotice("");
                }}
              >
                {getPendingCardRequest(ownerId) ? "Review pending request" : "New card"}
              </button>
            ) : (
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setReview(null);
                  setResult(null);
                  setError("");
                }}
              >
                Cancel
              </button>
            )}
          </div>
          {creating ? (
            review ? (
              <div className="resource-card-review">
                <div className="resource-review-card">
                  <ResourceIcon kind="cards" />
                  <span>{sandbox ? "Test card" : "Agentcard"}</span>
                  <strong>{money(review.amountCents)}</strong>
                  <small>{review.type === "single_use" ? "Single use" : "Multiple use"}</small>
                </div>
                <dl>
                  <div>
                    <dt>Assigned bots</dt>
                    <dd>
                      {review.botIds.length
                        ? review.botIds
                            .map((botId) => bots.find((bot) => bot.id === botId)?.name ?? "Bot")
                            .join(", ")
                        : "Workspace only"}
                    </dd>
                  </div>
                  <div>
                    <dt>Card limit</dt>
                    <dd>{money(review.amountCents)} USD</dd>
                  </div>
                  <div>
                    <dt>Usage</dt>
                    <dd>
                      {review.type === "single_use"
                        ? "One approved payment"
                        : "Multiple payments within the limit"}
                    </dd>
                  </div>
                  <div>
                    <dt>Funding</dt>
                    <dd>{sandbox ? "Sandbox balance" : "Your Agentcard balance"}</dd>
                  </div>
                </dl>
                <p className="resource-review-note">
                  {sandbox
                    ? "Creates a test card. No real funds are used."
                    : `Creating this card reserves ${money(review.amountCents)} from your Agentcard balance. No payment is made to a merchant.`}
                </p>
                {result?.gate ? (
                  <div className="resource-card-gate" role="status">
                    <p>{GATE_COPY[result.gate]}</p>
                    {actionURL ? (
                      <a
                        href={actionURL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn quiet"
                      >
                        Continue on Agentcard ↗
                      </a>
                    ) : null}
                    {result.retryAfterSeconds ? (
                      <span>Check again in about {result.retryAfterSeconds} seconds.</span>
                    ) : null}
                  </div>
                ) : null}
                <div className="resource-review-actions">
                  <button
                    type="button"
                    className="btn quiet"
                    disabled={busy || getPendingCardRequest(ownerId) !== null}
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
                    className="btn primary"
                    disabled={busy || model.loading}
                    aria-busy={busy}
                    onClick={issue}
                  >
                    {busy
                      ? "Creating…"
                      : result?.gate || error || getPendingCardRequest(ownerId)
                        ? "Retry card request"
                        : sandbox
                          ? "Create test card"
                          : "Create card"}
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="resource-card-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (cents !== null) {
                    setReview({
                      botIds: [...new Set(botIds)].sort(),
                      amountCents: cents,
                      type,
                      clientNonce: crypto.randomUUID(),
                    });
                    setResult(null);
                    setError("");
                  }
                }}
              >
                <label htmlFor={`${id}-amount`}>Card limit (USD)</label>
                <div className="resource-money-input">
                  <span>$</span>
                  <input
                    id={`${id}-amount`}
                    value={amount}
                    inputMode="decimal"
                    autoComplete="off"
                    onChange={(event) => setAmount(event.target.value)}
                    aria-describedby={`${id}-amount-help`}
                  />
                </div>
                <span id={`${id}-amount-help`} className="resource-field-hint">
                  $1–$20,000. Two decimal places at most.
                </span>
                <fieldset className="resource-card-types">
                  <legend>Card type</legend>
                  {(["single_use", "multi_use"] as const).map((option) => (
                    <label key={option}>
                      <input
                        type="radio"
                        name={`${id}-type`}
                        checked={type === option}
                        onChange={() => setType(option)}
                      />
                      <span>
                        <strong>{option === "single_use" ? "Single use" : "Multiple use"}</strong>
                        <small>
                          {option === "single_use"
                            ? "Closes after one approved payment."
                            : "Use until the total limit is reached."}
                        </small>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <CardBotPicker bots={bots} selected={botIds} onChange={setBotIds} />
                <button type="submit" className="btn primary" disabled={cents === null}>
                  Review card
                </button>
              </form>
            )
          ) : cards === null ? (
            <div className="resource-mail-empty" role="status">
              {error ? (
                <button type="button" className="btn quiet" onClick={() => void model.refresh()}>
                  Reload cards
                </button>
              ) : (
                "Loading cards…"
              )}
            </div>
          ) : cards.length === 0 ? (
            <div className="resource-empty resource-empty-small">
              <ResourceIcon kind="cards" />
              <h3>No cards yet</h3>
              <p>Create a card for your workspace, then choose which bots share it.</p>
            </div>
          ) : (
            <ul className="resource-card-list">
              {cards.map((card) => (
                <li key={card.id}>
                  <div className="resource-card-identity">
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
                    <span className="resource-card-status">{card.status.replaceAll("_", " ")}</span>
                  </div>
                  <div className="resource-card-balances">
                    <span>
                      <small>Card limit</small>
                      <strong>{money(card.limitCents)}</strong>
                    </span>
                    <span>
                      <small>Remaining</small>
                      <strong>{money(card.balanceCents)}</strong>
                    </span>
                  </div>
                  <div className="resource-card-assignment">
                    <span className="resource-assigned-bots">
                      <CardBotAvatars card={card} bots={bots} />
                      <span>
                        {card.assignedBotIds.length
                          ? card.assignedBotIds
                              .map((botId) => bots.find((bot) => bot.id === botId)?.name ?? "Bot")
                              .join(", ")
                          : "Workspace only"}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="text-btn"
                      aria-label={`Assign bots to card ${card.last4}`}
                      disabled={busy || card.status === "closed" || card.status === "closing"}
                      onClick={() =>
                        setAssigning({ cardId: card.id, botIds: [...card.assignedBotIds] })
                      }
                    >
                      Assign bots
                    </button>
                  </div>
                  {assigning?.cardId === card.id ? (
                    <div className="resource-assignment-editor">
                      <CardBotPicker
                        bots={bots}
                        selected={assigning.botIds}
                        disabled={busy}
                        onChange={(next) => setAssigning({ cardId: card.id, botIds: next })}
                      />
                      <div className="resource-review-actions">
                        <button
                          type="button"
                          className="btn quiet"
                          disabled={busy}
                          onClick={() => setAssigning(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn primary"
                          disabled={busy}
                          onClick={assign}
                        >
                          {busy ? "Saving…" : "Save assignment"}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {!creating && !sandbox ? (
            <details className="resource-account-setup">
              <summary>Agentcard account</summary>
              <div className="resource-actions">
                <button
                  type="button"
                  className="btn quiet"
                  disabled={busy}
                  onClick={() => void continueSetup("verification")}
                >
                  Verification
                </button>
                <button
                  type="button"
                  className="btn quiet"
                  disabled={busy}
                  onClick={() => void continueSetup("funding")}
                >
                  Payment method
                </button>
                <button
                  type="button"
                  className="btn quiet"
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  Refresh account
                </button>
              </div>
              {setupURL ? (
                <a
                  href={setupURL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="resource-hosted-link"
                >
                  Continue on Agentcard ↗
                </a>
              ) : null}
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}

function CardBotPicker({
  bots,
  selected,
  onChange,
  disabled = false,
}: {
  bots: readonly Bot[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="resource-bot-picker" disabled={disabled}>
      <legend>
        Assign to bots <span>{selected.length ? `${selected.length} selected` : "Optional"}</span>
      </legend>
      <p>Leave unassigned to keep this card in your workspace.</p>
      <div>
        {bots
          .filter((bot) => !bot.parentBotId)
          .map((bot) => (
            <label key={bot.id} data-selected={selected.includes(bot.id)}>
              <img src={botArt(bot)} alt="" />
              <span>{bot.name}</span>
              <input
                type="checkbox"
                checked={selected.includes(bot.id)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...new Set([...selected, bot.id])].sort()
                      : selected.filter((id) => id !== bot.id),
                  )
                }
              />
            </label>
          ))}
      </div>
      {selected.length ? (
        <button type="button" className="text-btn" onClick={() => onChange([])}>
          Keep workspace only
        </button>
      ) : null}
    </fieldset>
  );
}
