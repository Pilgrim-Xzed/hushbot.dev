import type { DeliveryFailure, Limit, TakeDownFailure } from "@hush/contracts";
import { DELIVERY_FAILURES } from "@hush/contracts";

/**
 * Thrown when a per-bot cap (sessions, schedules, spaces, pages per space) or the page
 * nesting depth would be exceeded. Carries only which limit, never content.
 */
export class LimitReachedError extends Error {
  constructor(readonly limit: Limit) {
    super("Limit reached");
    this.name = "LimitReachedError";
  }
}

/**
 * A provider call that did not deliver. `reason` is one of the fixed delivery
 * failure codes and the message its bare word: never the provider's own text,
 * a token, a header or a URL. Adapters throw it; core marks items and
 * connections by it.
 */
export class DeliveryError extends Error {
  constructor(readonly reason: DeliveryFailure) {
    super(`Delivery failed: ${reason}`);
    this.name = "DeliveryError";
  }
}

/**
 * A thread whose head went out but a later part did not. The head is live, so
 * it is the receipt: `remoteId` is its id and `at` when it posted, and the
 * item ends published with a "provider" failure, never re-posted. `parts`
 * are the ids of the replies that did go out after the head, in order, so a
 * take down can remove them too. A DeliveryError ("provider") so a provider
 * call's error mapping keeps it.
 */
export class PartialPublishError extends DeliveryError {
  constructor(
    readonly remoteId: string,
    readonly at: Date,
    readonly parts: readonly string[] = [],
  ) {
    super("provider");
    this.message = "Part of a thread failed";
    this.name = "PartialPublishError";
  }
}

/**
 * The head receipt a partial thread carries, with the reply ids sent after it
 * (empty when it names none), or null for any other error. Duck-typed, like
 * `deliveryReasonOf`.
 */
export function partialPublishOf(
  error: unknown,
): { remoteId: string; at: Date; parts: string[] } | null {
  if (typeof error !== "object" || error === null) return null;
  if (!("name" in error) || error.name !== "PartialPublishError") return null;
  if (!("remoteId" in error) || !("at" in error)) return null;
  const { remoteId, at } = error;
  if (typeof remoteId !== "string" || !(at instanceof Date) || Number.isNaN(at.getTime())) {
    return null;
  }
  const listed = "parts" in error && Array.isArray(error.parts) ? error.parts : [];
  const parts = listed.filter((part): part is string => typeof part === "string");
  return { remoteId, at, parts };
}

/**
 * The owner's Take down did not finish: "auth" when the account needs
 * reconnecting, "provider" for anything else the provider answered (a rate
 * limit included). Fixed codes only, never the provider's text or a URL.
 */
export class TakeDownError extends Error {
  constructor(readonly reason: TakeDownFailure) {
    super(`Take down failed: ${reason}`);
    this.name = "TakeDownError";
  }
}

/**
 * An Allow that cannot stand: no connections hub, a destination that is not
 * connected or doesn't take the channel, a CMS that can't unpublish, or the
 * scope's skill turned off. Carries no detail; the API answers MANDATE_REFUSED.
 */
export class MandateRefusedError extends Error {
  constructor() {
    super("Mandate refused");
    this.name = "MandateRefusedError";
  }
}

/** Thrown by `MarketingAutopilotRepo.save` when the stored version moved on (or the row exists on create). */
export class MarketingAutopilotConflictError extends Error {
  constructor() {
    super("Autopilot changed");
    this.name = "MarketingAutopilotConflictError";
  }
}

const DELIVERY_FAILURE_SET: ReadonlySet<string> = new Set(DELIVERY_FAILURES);

/**
 * The fixed reason an adapter failure carries, or null for any other error.
 * Duck-typed on `reason`, so an adapter's own error class counts too.
 */
export function deliveryReasonOf(error: unknown): DeliveryFailure | null {
  if (typeof error !== "object" || error === null || !("reason" in error)) return null;
  const { reason } = error;
  return typeof reason === "string" && DELIVERY_FAILURE_SET.has(reason)
    ? (reason as DeliveryFailure)
    : null;
}

/** Errors a fetch throws when the provider cannot be reached at all. */
const NETWORK_ERROR_NAMES: ReadonlySet<string> = new Set([
  "TypeError",
  "AbortError",
  "TimeoutError",
  "FetchFailedError",
]);

/**
 * As `deliveryReasonOf`, with "network" for a fetch that never reached the
 * provider and "provider" for anything else: an unknown failure is still
 * never echoed.
 */
export function deliveryFailureOf(error: unknown): DeliveryFailure {
  const reason = deliveryReasonOf(error);
  if (reason) return reason;
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : null;
  return typeof name === "string" && NETWORK_ERROR_NAMES.has(name) ? "network" : "provider";
}

/** A sealed secret that is gone or will not open; one of three fixed texts. */
export class VaultError extends Error {
  constructor(message: "Secret not found" | "Secret unreadable" | "Secret too large") {
    super(message);
    this.name = "VaultError";
  }
}

/** Thrown when the connection does not exist or belongs to another bot or owner. */
export class ConnectionNotFoundError extends Error {
  constructor() {
    super("Connection not found");
    this.name = "ConnectionNotFoundError";
  }
}

/** This server has no client credentials or adapter for the provider. */
export class ProviderUnavailableError extends Error {
  constructor() {
    super("Provider not available");
    this.name = "ProviderUnavailableError";
  }
}

/** The callback's state is unknown, already used, expired, or bound to another owner, bot or provider. */
export class ConnectionStateError extends Error {
  constructor() {
    super("Connection state invalid");
    this.name = "ConnectionStateError";
  }
}
