import type { Message, SendMessageInput } from "@hush/contracts";
import {
  MESSAGE_TEXT_MAX_LENGTH,
  MODEL_ID_MAX_LENGTH,
  ScheduleEffortSchema,
} from "@hush/contracts";
import { ORPCError } from "@orpc/client";

/** A bot's one send on its way, kept with its nonce until the server accepts or refuses it. */
export type PendingSend = {
  nonce: string;
  text: string;
  site?: string;
  answering?: NonNullable<SendMessageInput["answering"]>;
  /** The reply settings the owner sent with; repeated exactly on every attempt. */
  options: Pick<SendMessageInput, "model" | "effort" | "autoApprove">;
  /** Epoch ms when the draft was committed. */
  startedAt: number;
  /** The highest durable seq this tab had seen for the chat at commit: the server's copy lands after it. */
  afterSeq: number;
};

/**
 * This tab's pending sends, stored as `{ userId, sends }` (sends by bot id) under the
 * signed-in user's opaque id; user content stays on the owner's device.
 */
export const PENDING_SENDS_KEY = "hush.pending-sends";

/** One attempt may take this long before it counts as unknown. */
export const SEND_ATTEMPT_TIMEOUT_MS = 30_000;

/**
 * This attempt settled nothing the owner must act on: its outcome is unknown or deferred (the
 * record stays and retries), or the server had already taken the send. Nothing is lost, and the
 * words are not handed back.
 */
export class SendUnsettledError extends Error {
  constructor() {
    super("Send outcome unknown");
    this.name = "SendUnsettledError";
  }
}

/** refused: drop the nonce. deferred: the server may hold it, or the same owner returns; keep it. unknown: keep it. */
export type SendOutcome = "refused" | "deferred" | "unknown";

/** Raised before the nonce lookup (plan, archive) or before the request reached it (an ended session). */
const DEFERRED_CODES: ReadonlySet<string> = new Set([
  "SUBSCRIPTION_REQUIRED",
  "ARCHIVED",
  "UNAUTHORIZED",
]);

/**
 * The typed refusals the Hush API gives a send without storing it. Any other 4xx (a proxy's
 * 408 or 429 above all) says nothing of an earlier try the server may have kept: unknown.
 */
const REFUSED_CODES: ReadonlySet<string> = new Set([
  "BAD_REQUEST",
  "NOT_FOUND",
  "CONFLICT",
  "RUN_ACTIVE",
  "SEND_MISMATCH",
  "FORBIDDEN",
  "PAYLOAD_TOO_LARGE",
]);

/** The codes only the Hush API's own typed errors carry: a proxy's answer can never be one. */
const TYPED_CODES: ReadonlySet<string> = new Set(["RUN_ACTIVE", "SEND_MISMATCH"]);

/**
 * oRPC gives an error answer that was not the API's own (a proxy's page or a front end's JSON)
 * the common code for its status, with the response in `data`: it proves nothing of the API.
 */
function foreignAnswer(error: ORPCError<string, unknown>): boolean {
  const data = error.data;
  return (
    typeof data === "object" &&
    data !== null &&
    "status" in data &&
    "headers" in data &&
    "body" in data
  );
}

/**
 * `retry`: an earlier attempt carried this nonce and may have reached the server, so only the
 * API's own refusal settles it; a front end's 4xx (a load balancer, a WAF, a revision swap)
 * says nothing of what the server holds.
 */
export function classifySendError(error: unknown, retry = false): SendOutcome {
  if (!(error instanceof ORPCError) || error.status < 400 || error.status >= 500) return "unknown";
  if (DEFERRED_CODES.has(error.code)) return "deferred";
  if (retry && (foreignAnswer(error) || (TYPED_CODES.has(error.code) && !error.defined)))
    return "unknown";
  return REFUSED_CODES.has(error.code) ? "refused" : "unknown";
}

/** Opaque ids only: a bot id or a nonce. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAnswering(value: unknown): value is PendingSend["answering"] {
  return (
    isObject(value) &&
    typeof value.blockId === "string" &&
    value.blockId.length > 0 &&
    Array.isArray(value.selected) &&
    value.selected.every((index) => Number.isInteger(index) && (index as number) >= 0)
  );
}

function isOptions(value: unknown): value is PendingSend["options"] {
  return (
    isObject(value) &&
    (value.model === undefined ||
      (typeof value.model === "string" &&
        value.model.length > 0 &&
        value.model.length <= MODEL_ID_MAX_LENGTH)) &&
    (value.effort === undefined || ScheduleEffortSchema.safeParse(value.effort).success) &&
    (value.autoApprove === undefined || typeof value.autoApprove === "boolean")
  );
}

function isPendingSend(value: unknown): value is PendingSend {
  if (!isObject(value)) return false;
  const text = typeof value.text === "string" ? value.text.trim() : "";
  return (
    typeof value.nonce === "string" &&
    ID_PATTERN.test(value.nonce) &&
    text.length >= 1 &&
    text.length <= MESSAGE_TEXT_MAX_LENGTH &&
    (value.site === undefined || typeof value.site === "string") &&
    (value.answering === undefined || isAnswering(value.answering)) &&
    isOptions(value.options) &&
    typeof value.startedAt === "number" &&
    Number.isFinite(value.startedAt) &&
    typeof value.afterSeq === "number" &&
    Number.isInteger(value.afterSeq) &&
    value.afterSeq >= 0
  );
}

/** Exactly the record's seven fields, whatever else the value carries. */
function pick(record: PendingSend): PendingSend {
  const { model, effort, autoApprove } = record.options;
  return {
    nonce: record.nonce,
    text: record.text,
    ...(record.site !== undefined ? { site: record.site } : {}),
    ...(record.answering !== undefined
      ? {
          answering: {
            blockId: record.answering.blockId,
            selected: [...record.answering.selected],
          },
        }
      : {}),
    options: {
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(autoApprove !== undefined ? { autoApprove } : {}),
    },
    startedAt: record.startedAt,
    afterSeq: record.afterSeq,
  };
}

function removeStored(): void {
  try {
    sessionStorage.removeItem(PENDING_SENDS_KEY);
  } catch {
    // Storage is optional; nothing was kept.
  }
}

/** This user's pending sends. Another account's, or anything malformed, is removed and reads empty. */
export function loadPendingSends(userId: string): Record<string, PendingSend> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(sessionStorage.getItem(PENDING_SENDS_KEY) ?? "null");
  } catch {
    removeStored();
    return {};
  }
  if (!isObject(parsed) || parsed.userId !== userId || !isObject(parsed.sends)) {
    removeStored();
    return {};
  }
  const records: Record<string, PendingSend> = {};
  for (const [botId, value] of Object.entries(parsed.sends)) {
    if (ID_PATTERN.test(botId) && isPendingSend(value)) records[botId] = pick(value);
  }
  return records;
}

export function storePendingSends(
  userId: string,
  records: Readonly<Record<string, PendingSend>>,
): void {
  const sends = Object.fromEntries(
    Object.entries(records).map(([botId, record]) => [botId, pick(record)]),
  );
  try {
    if (Object.keys(sends).length === 0) sessionStorage.removeItem(PENDING_SENDS_KEY);
    else sessionStorage.setItem(PENDING_SENDS_KEY, JSON.stringify({ userId, sends }));
  } catch {
    // The records still work in memory for this screen when storage is unavailable.
  }
}

/** Sign-out: the owner's unsent words leave the tab with them. */
export function clearPendingSends(): void {
  removeStored();
}

/** The server's copy of this send: the owner's message with its words, or its site. */
export function matchesPendingSend(record: PendingSend, message: Message): boolean {
  if (message.role !== "user" || message.scheduleId !== undefined) return false;
  const first = message.blocks[0];
  if (record.site !== undefined) return first?.kind === "site" && first.url === record.site;
  return (
    first?.kind === "text" &&
    first.marketingReceipt === undefined &&
    first.appReceipt === undefined &&
    first.text === record.text
  );
}
