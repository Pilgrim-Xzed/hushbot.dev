import { createHash, randomUUID } from "node:crypto";
import type {
  CreateBotInput as BotCreationInput,
  CreateBotSessionInput as BotSessionCreationInput,
} from "@hush/contracts";
import {
  BOT_NAME_MAX_LENGTH,
  BOT_SESSION_LIMIT,
  CreateBotInput,
  CreateBotSessionInput,
  findBotTemplate,
  narrationBoundary,
  RenameBotInput,
} from "@hush/contracts";
import { retryBotTemplateSetup, templateSpaceId } from "./bot-templates.js";
import { readThreadSource } from "./bot-threads.js";
import { BotNotFoundError, historyText, RunActiveError, requireBot } from "./chat.js";
import type { Bot, Session, User } from "./domain.js";
import { requireEntitlement } from "./entitlements.js";
import { LimitReachedError } from "./errors.js";
import {
  generateAccountNumber,
  generateSessionToken,
  hashAccountNumber,
  hashSessionToken,
  InvalidAccountNumberError,
  isSessionRenewalDue,
  normalizeAccountNumber,
  SESSION_TTL_MS,
} from "./identity.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";

export interface ServiceDeps {
  repos: Repos;
  now: () => Date;
}

export interface IssuedSession {
  /** The bearer secret; only its hash is stored. Never logged. */
  token: string;
  expiresAt: Date;
}

function issueSession(userId: string, createdAt: Date): { session: Session; token: string } {
  const token = generateSessionToken();
  return {
    token,
    session: {
      tokenHash: hashSessionToken(token),
      userId,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + SESSION_TTL_MS),
    },
  };
}

/**
 * Creates an anonymous user and its first session in one atomic write. The
 * returned accountNumber is shown once and never stored or logged. A presented
 * `revokeToken` (the caller's previous session) is revoked first.
 */
export async function onboard(
  deps: ServiceDeps,
  opts: { revokeToken?: string } = {},
): Promise<{ user: User; accountNumber: string; session: IssuedSession }> {
  if (opts.revokeToken) await deps.repos.sessions.delete(hashSessionToken(opts.revokeToken));
  const accountNumber = generateAccountNumber();
  const createdAt = deps.now();
  const user: User = {
    id: randomUUID(),
    accountHash: hashAccountNumber(normalizeAccountNumber(accountNumber)),
    createdAt,
    backupConfirmedAt: null,
  };
  const { session, token } = issueSession(user.id, createdAt);
  await deps.repos.users.createWithSession(user, session);
  return { user, accountNumber, session: { token, expiresAt: session.expiresAt } };
}

/**
 * Null on malformed or unknown account numbers — callers learn nothing more.
 * On success the presented `revokeToken` is revoked, and the backup counts as
 * confirmed: the caller just proved they hold the number.
 */
export async function login(
  deps: ServiceDeps,
  accountNumber: string,
  opts: { revokeToken?: string } = {},
): Promise<IssuedSession | null> {
  let normalized: string;
  try {
    normalized = normalizeAccountNumber(accountNumber);
  } catch (error) {
    if (error instanceof InvalidAccountNumberError) {
      return null;
    }
    throw error;
  }
  const user = await deps.repos.users.findByAccountHash(hashAccountNumber(normalized));
  if (!user) {
    return null;
  }
  const createdAt = deps.now();
  const { session, token } = issueSession(user.id, createdAt);
  if (opts.revokeToken) await deps.repos.sessions.delete(hashSessionToken(opts.revokeToken));
  await deps.repos.sessions.create(session);
  await deps.repos.users.markBackupConfirmed(user.id, createdAt);
  return { token, expiresAt: session.expiresAt };
}

/**
 * A session is valid strictly before expiresAt; expired sessions are removed.
 * A valid session slides to a fresh SESSION_TTL_MS at most once per day;
 * `renewed` tells the caller to re-issue its cookie with the new `expiresAt`.
 */
export async function authenticate(
  deps: ServiceDeps,
  token: string,
): Promise<{ user: User; expiresAt: Date; renewed: boolean } | null> {
  const session = await deps.repos.sessions.findByTokenHash(hashSessionToken(token));
  if (!session) {
    return null;
  }
  const now = deps.now();
  if (now.getTime() >= session.expiresAt.getTime()) {
    await deps.repos.sessions.delete(session.tokenHash);
    return null;
  }
  const user = await deps.repos.users.findById(session.userId);
  if (!user) {
    return null;
  }
  if (!isSessionRenewalDue(session.expiresAt, now)) {
    return { user, expiresAt: session.expiresAt, renewed: false };
  }
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await deps.repos.sessions.touch(session.tokenHash, expiresAt);
  return { user, expiresAt, renewed: true };
}

/**
 * Whether a session is still valid, without deleting or renewing it. Open
 * streams re-check with this: they cannot re-issue the cookie a renewal must
 * carry, so renewing there would slide the session past its cookie.
 */
export async function isSessionValid(deps: ServiceDeps, token: string): Promise<boolean> {
  const session = await deps.repos.sessions.findByTokenHash(hashSessionToken(token));
  if (!session || deps.now().getTime() >= session.expiresAt.getTime()) return false;
  return (await deps.repos.users.findById(session.userId)) !== null;
}

export async function logout(deps: ServiceDeps, token: string): Promise<void> {
  await deps.repos.sessions.delete(hashSessionToken(token));
}

/** Marks the account number as saved; the first confirmation wins. */
export async function confirmBackup(deps: ServiceDeps, userId: string): Promise<void> {
  await deps.repos.users.markBackupConfirmed(userId, deps.now());
}

/** Deletes every expired session; returns how many were removed. */
export async function sweepExpiredSessions(deps: ServiceDeps): Promise<number> {
  return deps.repos.sessions.deleteExpired(deps.now());
}

export async function createBot(
  deps: ServiceDeps & { locks: BotLocks },
  input: { userId: string } & BotCreationInput,
): Promise<Bot> {
  const parsed = CreateBotInput.safeParse(input);
  if (!parsed.success) throw new Error("Invalid bot settings");
  // One create per user at a time, so the bot limit's count and the insert
  // it guards cannot interleave with another create.
  const bot = await deps.locks.withLock(`user:${input.userId}`, async () => {
    const id = parsed.data.clientNonce
      ? createHash("sha256")
          .update(JSON.stringify(["hush-bot", input.userId, parsed.data.clientNonce]))
          .digest("hex")
      : randomUUID();
    const existing = parsed.data.clientNonce ? await deps.repos.bots.findById(id) : null;
    if (existing) {
      if (
        existing.userId !== input.userId ||
        existing.parentBotId ||
        existing.templateId !== parsed.data.templateId
      )
        throw new BotNotFoundError();
      return existing;
    }
    // Gate before anything is written: plan and bot limit.
    await requireEntitlement(deps, input.userId, { kind: "create_bot" });
    // Settings only: `introduce` is the caller's to act on (`introduceBot`).
    const bot: Bot = {
      id,
      userId: input.userId,
      name: parsed.data.name,
      description:
        parsed.data.description ||
        (parsed.data.templateId
          ? (findBotTemplate(parsed.data.templateId)?.description ?? "")
          : ""),
      character: parsed.data.character,
      ...(parsed.data.templateId
        ? {
            templateId: parsed.data.templateId,
            templateSpaceId: templateSpaceId(id),
            templateSetup: "pending" as const,
          }
        : {}),
      createdAt: deps.now(),
    };
    if (parsed.data.clientNonce) {
      const saved = await deps.repos.bots.createOnce(bot);
      // A second process may have won after the earlier read. The nonce still
      // names the first creation; it must never silently switch template kind.
      if (saved.userId !== input.userId || saved.parentBotId || saved.templateId !== bot.templateId)
        throw new BotNotFoundError();
      return saved;
    }
    await deps.repos.bots.create(bot);
    return bot;
  });
  return bot.templateId
    ? retryBotTemplateSetup(deps, { userId: input.userId, botId: bot.id })
    : bot;
}

export async function listBots(deps: ServiceDeps, userId: string): Promise<Bot[]> {
  return deps.repos.bots.listByUserId(userId);
}

/** Bot names are user content: owned bots only, never logged, never plan-gated. */
export async function renameBot(
  deps: ServiceDeps,
  input: { userId: string } & RenameBotInput,
): Promise<Bot> {
  const parsed = RenameBotInput.safeParse(input);
  if (!parsed.success) throw new Error("Invalid bot name");
  const bot = await requireBot(deps, input.userId, parsed.data.botId);
  await deps.repos.bots.rename(bot.id, parsed.data.name);
  return { ...bot, name: parsed.data.name };
}

/** A parent's open sub tasks (reply threads and the Gather session included): the active cap counts these alone. */
function openSessions(bots: readonly Bot[], parentId: string): number {
  return bots.filter((bot) => bot.parentBotId === parentId && !bot.archivedAt).length;
}

/** A task session is independently runnable, while inheriting its parent bot's settings. */
export async function createBotSession(
  deps: ServiceDeps & { locks: BotLocks },
  input: { userId: string } & BotSessionCreationInput,
): Promise<Bot> {
  const parsed = CreateBotSessionInput.safeParse(input);
  if (!parsed.success) throw new Error("Invalid task settings");
  return deps.locks.withLock(`user:${input.userId}`, async () => {
    const thread = parsed.data.sourceMessageId
      ? await readThreadSource(deps, input.userId, parsed.data.botId, parsed.data.sourceMessageId)
      : undefined;
    const parent = thread?.parent ?? (await requireBot(deps, input.userId, parsed.data.botId));
    if (parent.parentBotId) throw new BotNotFoundError();
    await requireEntitlement(deps, input.userId, { kind: "send" });
    const id = thread
      ? createHash("sha256")
          .update(
            JSON.stringify([
              "hush-reply-thread",
              input.userId,
              thread.source.id,
              thread.message.id,
            ]),
          )
          .digest("hex")
      : parsed.data.clientNonce
        ? createHash("sha256")
            .update(
              JSON.stringify(["hush-subtask", input.userId, parent.id, parsed.data.clientNonce]),
            )
            .digest("hex")
        : randomUUID();
    const existing = await deps.repos.bots.findById(id);
    if (existing) {
      if (
        existing.userId !== input.userId ||
        existing.parentBotId !== parent.id ||
        existing.threadSourceBotId !== thread?.source.id ||
        existing.threadSourceMessageId !== thread?.message.id
      )
        throw new BotNotFoundError();
      return existing;
    }
    const bots = await deps.repos.bots.listByUserId(input.userId);
    if (openSessions(bots, parent.id) >= BOT_SESSION_LIMIT) throw new LimitReachedError("sessions");
    const session: Bot = {
      id,
      userId: parent.userId,
      parentBotId: parent.id,
      name: thread
        ? historyText({
            blocks: thread.message.blocks.slice(narrationBoundary(thread.message.blocks) + 1),
          })
            .split(/\r?\n/)
            .find((line) => line.trim())
            ?.replace(/[#*_`>[\]]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, BOT_NAME_MAX_LENGTH) || "Thread"
        : parsed.data.name,
      task: parsed.data.task,
      ...(thread
        ? { threadSourceBotId: thread.source.id, threadSourceMessageId: thread.message.id }
        : {}),
      description: parent.description,
      character: parent.character,
      ...(parent.templateId ? { templateId: parent.templateId } : {}),
      ...(parent.templateSpaceId ? { templateSpaceId: parent.templateSpaceId } : {}),
      ...(parent.templateSetup ? { templateSetup: parent.templateSetup } : {}),
      createdAt: deps.now(),
    };
    const saved = await deps.repos.bots.createTaskSession(session);
    if (
      saved.userId !== input.userId ||
      saved.parentBotId !== parent.id ||
      saved.threadSourceBotId !== thread?.source.id ||
      saved.threadSourceMessageId !== thread?.message.id
    )
      throw new BotNotFoundError();
    return saved;
  });
}

/**
 * Shelves a task session: closed to sends, runs and schedules, no longer
 * counted toward BOT_SESSION_LIMIT; its id and history stay. Refused with
 * RunActiveError while a run is queued or running (the owner stops first;
 * nothing is stopped here). Idempotent. Root bots read as missing.
 */
export async function archiveBotSession(
  deps: ServiceDeps & { locks: BotLocks },
  input: { userId: string; botId: string },
): Promise<Bot> {
  return deps.locks.withLock(`user:${input.userId}`, async () => {
    const bot = await requireBot(deps, input.userId, input.botId);
    if (!bot.parentBotId) throw new BotNotFoundError();
    if (bot.archivedAt) return bot;
    // The bot lock: a send or a claim in flight cannot land a run on a shelved task.
    return deps.locks.withLock(bot.id, async () => {
      if (await deps.repos.runs.findActiveByBot(bot.id)) throw new RunActiveError();
      await deps.repos.bots.archive(bot.id, deps.now());
      const archived = await deps.repos.bots.findById(bot.id);
      if (!archived) throw new BotNotFoundError();
      return archived;
    });
  });
}

/** Reinstates an archived task session, checked like a new one: the plan and the active cap. Idempotent. */
export async function restoreBotSession(
  deps: ServiceDeps & { locks: BotLocks },
  input: { userId: string; botId: string },
): Promise<Bot> {
  return deps.locks.withLock(`user:${input.userId}`, async () => {
    const bot = await requireBot(deps, input.userId, input.botId);
    if (!bot.parentBotId) throw new BotNotFoundError();
    if (!bot.archivedAt) return bot;
    await requireEntitlement(deps, input.userId, { kind: "send" });
    const bots = await deps.repos.bots.listByUserId(input.userId);
    if (openSessions(bots, bot.parentBotId) >= BOT_SESSION_LIMIT)
      throw new LimitReachedError("sessions");
    await deps.repos.bots.restore(bot.id);
    const restored = await deps.repos.bots.findById(bot.id);
    if (!restored) throw new BotNotFoundError();
    return restored;
  });
}
