import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { MarketingAnswer, MarketingBlock, MarketingResponse } from "@hush/contracts";
import {
  destinationAcceptsChannel,
  MarketingAnswerSchema,
  MarketingReceiptSchema,
  marketingAnswerText,
  validateMarketingAnswer,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { wireMessage } from "./chat.js";
import { ensureCmoSlots, planChannelSkills } from "./cmo-slots.js";
import { cmoPageId, cmoStructure } from "./cmo-structure.js";
import { findConnectedDestination } from "./connections.js";
import type { Bot, MarketingItem, Message } from "./domain.js";
import type { JobQueue } from "./jobs.js";
import {
  enqueueMarketingDelivery,
  handoffMarketingItem,
  isStandingGrantActive,
  marketingItemsFromResponse,
  standingGrantFromRequest,
} from "./marketing-items.js";
import { browserPostError } from "./marketing-tool.js";
import { announceSpaceChange, editPage, PageConflictError, PageNotFoundError } from "./spaces.js";

/**
 * The chat deps plus the job queue an authorization hands api items to.
 * Absent (an API without one), api items are still recorded authorized and
 * wait for a retry or the next queue to pick them up.
 */
export type MarketingAnswerDeps = ChatDeps & { jobs?: Pick<JobQueue, "enqueue"> | null };

/** Only the server writes this id; ordinary client text cannot forge a card response. */
const MARKETING_ANSWER_BLOCK_PREFIX = "marketing-answer-";

/** Bind recovery to the exact proposal without placing internal ids in the visible message. */
export function marketingAnswerBlockId(
  answer: Pick<MarketingAnswer, "blockId" | "version">,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([answer.blockId, answer.version]))
    .digest("hex");
  return `${MARKETING_ANSWER_BLOCK_PREFIX}${digest.slice(0, 64 - MARKETING_ANSWER_BLOCK_PREFIX.length)}`;
}

/** Invalid or stale structured decisions never degrade into a generic approval message. */
export class MarketingAnswerError extends Error {
  constructor() {
    super(
      "This marketing card cannot accept that response. Refresh the conversation and try again.",
    );
    this.name = "MarketingAnswerError";
  }
}

export interface AnsweredMarketing {
  message: Message;
  block: MarketingBlock;
  response: MarketingResponse;
  text: string;
  /** Where a confirmed plan's slots are placed; sent with the decision, never stored on it. */
  timeZone?: string;
}

function decision(
  message: Message | null,
  input: MarketingAnswer,
  replay: boolean,
): AnsweredMarketing {
  const parsed = MarketingAnswerSchema.safeParse(input);
  if (!parsed.success || message?.role !== "bot") throw new MarketingAnswerError();
  const block = message.blocks.find(
    (candidate): candidate is MarketingBlock =>
      candidate.kind === "marketing" && candidate.id === parsed.data.blockId,
  );
  if (!block || (!replay && block.response)) throw new MarketingAnswerError();
  // Replay validates the original immutable proposal, then checks an existing
  // response below. It never treats an already-recorded decision as a new one.
  const original = { ...block, response: undefined };
  const response = validateMarketingAnswer(original, parsed.data);
  if (!response || (block.response && !isDeepStrictEqual(block.response, response)))
    throw new MarketingAnswerError();
  // New policy must not invalidate a durable server-owned receipt from an
  // earlier version. Recovery still proves its exact message and snapshot;
  // execution tools enforce today's scope before any browser work.
  if (
    !replay &&
    response.action === "authorize" &&
    response.snapshot.type === "publish" &&
    response.snapshot.items.some((item) => item.path === "browser" && browserPostError(item))
  )
    throw new MarketingAnswerError();
  return {
    message,
    block,
    response,
    text: marketingAnswerText(original, parsed.data),
    ...(parsed.data.timeZone ? { timeZone: parsed.data.timeZone } : {}),
  };
}

/** Called under the bot lock, before any durable write or run is created. */
export async function marketingAnswered(
  deps: ChatDeps,
  botId: string,
  answer: MarketingAnswer,
): Promise<AnsweredMarketing> {
  return decision(await deps.repos.messages.findLatestByBot(botId), answer, false);
}

/**
 * A retry is authorized only by its durable server-created user message. The
 * caller cannot turn an ordinary message, or a different selection/edit, into
 * an approval by reusing its nonce. Later replies do not erase valid retries.
 */
export async function replayMarketingAnswer(
  deps: ChatDeps,
  botId: string,
  existing: Message,
  answer: MarketingAnswer | undefined,
): Promise<AnsweredMarketing | null> {
  const recovered = await storedMarketingAnswer(deps, botId, existing);
  if (!recovered && !answer) return null;
  if (!recovered || !answer) throw new MarketingAnswerError();
  const proposed = decision(recovered.message, answer, true);
  if (
    proposed.block.id !== recovered.block.id ||
    proposed.block.version !== recovered.block.version ||
    proposed.text !== recovered.text ||
    !isDeepStrictEqual(proposed.response, recovered.response)
  )
    throw new MarketingAnswerError();
  // The stored receipt carries no zone; the resent decision does, so a
  // replayed plan confirmation still places its slots where the owner is.
  return proposed.timeZone ? { ...recovered, timeZone: proposed.timeZone } : recovered;
}

/** Recover without client memory after a refresh or interrupted response. */
export async function storedMarketingAnswer(
  deps: ChatDeps,
  botId: string,
  existing: Message,
): Promise<AnsweredMarketing | null> {
  const stored = existing.blocks.length === 1 ? existing.blocks[0] : undefined;
  const recorded = stored?.kind === "text" && stored.id?.startsWith(MARKETING_ANSWER_BLOCK_PREFIX);
  const receipt = stored?.kind === "text" ? stored.marketingReceipt : undefined;
  if (!recorded && !receipt) return null;
  if (!recorded || !receipt || existing.role !== "user" || existing.scheduleId)
    throw new MarketingAnswerError();
  const parsed = MarketingReceiptSchema.safeParse(receipt);
  if (!parsed.success) throw new MarketingAnswerError();
  const answer = MarketingAnswerSchema.parse({
    blockId: parsed.data.blockId,
    ...parsed.data.response,
  });
  const previous = (await deps.repos.messages.listByBot(botId))
    .filter((message) => message.seq < existing.seq)
    .at(-1);
  const answered = decision(previous ?? null, answer, true);
  if (
    stored.text !== answered.text ||
    stored.id !== marketingAnswerBlockId(answer) ||
    !isDeepStrictEqual(answered.response, parsed.data.response)
  )
    throw new MarketingAnswerError();
  return answered;
}

/**
 * Record only after the canonical user message is durable, and before its run
 * can start. The decision's effects go first: each is idempotent and keyed to
 * the card, so effects lost to a crash are replayed by the next recovery,
 * while a recorded response always has its effects. Clone first: a failed
 * storage write cannot optimistically mark an in-memory history or emitted
 * card as approved. Read back because the repository intentionally makes
 * updates to deleted messages a no-op.
 */
export async function recordMarketingAnswer(
  deps: MarketingAnswerDeps,
  botId: string,
  answered: AnsweredMarketing,
): Promise<void> {
  const updated = structuredClone(answered.message);
  const block = updated.blocks.find(
    (candidate): candidate is MarketingBlock =>
      candidate.kind === "marketing" && candidate.id === answered.block.id,
  );
  if (!block) throw new MarketingAnswerError();
  // The durable response is the commit marker for its effects. A completed
  // receipt replay must not restore an older plan over later owner choices.
  // Missing responses still replay effects to heal an interrupted write.
  if (block.response) {
    if (!isDeepStrictEqual(block.response, answered.response)) throw new MarketingAnswerError();
    return;
  }
  await applyMarketingDecision(deps, botId, answered);
  block.response = structuredClone(answered.response);
  await deps.repos.messages.update(updated);
  const saved = (await deps.repos.messages.listByBot(botId)).find(
    (message) => message.id === updated.id,
  );
  const savedBlock = saved?.blocks.find(
    (candidate): candidate is MarketingBlock =>
      candidate.kind === "marketing" && candidate.id === answered.block.id,
  );
  if (!saved || !isDeepStrictEqual(savedBlock?.response, answered.response))
    throw new MarketingAnswerError();
  await deps.events.append(botId, (seq) => ({
    type: "message.updated",
    seq,
    message: wireMessage(saved),
  }));
}

/**
 * What the owner's decision sets in motion: ledger rows for authorized items
 * and applied fixes (api items queued for delivery, or handed off when their
 * destination is not connected), the standing grant an authorization may
 * carry, the Voice page's note of what they edited, and the slot schedules a
 * confirmed plan turns on. Each step is idempotent, since a replayed or
 * recovered decision applies them again.
 */
async function applyMarketingDecision(
  deps: MarketingAnswerDeps,
  botId: string,
  answered: AnsweredMarketing,
): Promise<void> {
  const bot = await deps.repos.bots.findById(botId);
  if (!bot) return;
  const { block, response } = answered;
  const now = deps.now();
  const items = marketingItemsFromResponse({
    botId,
    blockId: block.id,
    response,
    now,
    card: block.card,
    // A card item bound to a section or fixed page is not an article page.
    ...(bot.templateId === "cmo" && bot.templateSpaceId
      ? { fixedPageIds: new Set(cmoStructure(bot.templateSpaceId).keys.keys()) }
      : {}),
  });
  const connected = new Set<string>();
  for (const proposed of items) {
    const item =
      proposed.path === "api" && proposed.destinationId
        ? (await destinationConnected(deps, proposed))
          ? proposed
          : handoffMarketingItem(proposed)
        : proposed;
    if (item.path === "api" && item.destinationId) connected.add(item.destinationId);
    if (!(await deps.repos.marketingItems.findById(item.id))) {
      await deps.repos.marketingItems.create(item);
    }
    // Queued after the row exists, and again on a replay: the job is
    // idempotent, so a delivery lost to a crash is the only thing this repeats.
    if (item.path === "api") await enqueueMarketingDelivery(deps.jobs, item, now);
  }
  // A grant is only worth keeping for a destination an item just went to.
  if (response.standingGrant && connected.has(response.standingGrant.destinationId)) {
    await grantOnce(deps, botId, block.id, response.standingGrant, now);
  }
  if (response.edits?.length) await learnVoice(deps, bot, block, response);
  if (
    response.action === "confirm" &&
    response.snapshot.type === "plan" &&
    response.workMode !== "once" &&
    bot.templateId
  ) {
    await ensureCmoSlots(
      deps,
      bot,
      planChannelSkills(response.snapshot.channels),
      answered.timeZone,
    );
  }
}

/**
 * Whether the item's destination is one of the bot's connected destinations
 * and takes its channel. A lookup that fails counts as not connected: the
 * item is handed off rather than queued for a delivery that cannot work.
 */
async function destinationConnected(
  deps: Pick<ChatDeps, "repos" | "now">,
  item: Pick<MarketingItem, "botId" | "channel" | "destinationId">,
): Promise<boolean> {
  if (!item.destinationId) return false;
  try {
    const target = await findConnectedDestination(deps, {
      botId: item.botId,
      destinationId: item.destinationId,
    });
    return target !== null && destinationAcceptsChannel(target.destination, item.channel);
  } catch {
    return false;
  }
}

/**
 * The card's standing grant, created once: its id is the card's, so a
 * replayed decision finds it. A new grant ends any live one for the same
 * scope and destination, so one cap applies there.
 */
async function grantOnce(
  deps: Pick<ChatDeps, "repos">,
  botId: string,
  blockId: string,
  request: NonNullable<MarketingResponse["standingGrant"]>,
  now: Date,
): Promise<void> {
  const grant = standingGrantFromRequest({ botId, blockId, request, now });
  if (await deps.repos.standingGrants.findById(botId, grant.id)) return;
  for (const existing of await deps.repos.standingGrants.listByBot(botId)) {
    if (
      isStandingGrantActive(existing, now) &&
      existing.scope === request.scope &&
      existing.destinationId === request.destinationId
    ) {
      await deps.repos.standingGrants.update({ ...existing, revokedAt: now });
    }
  }
  await deps.repos.standingGrants.create(grant);
}

export const VOICE_LEARNED_HEADING = "## Learned from your edits";
/** A Voice line's summary of one edit; never the full original. */
export const VOICE_SUMMARY_MAX_LENGTH = 200;
const VOICE_QUOTE_MAX = 60;

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/**
 * How the owner changed a body, word by word: how many words went and came,
 * and the changed span, quoted short. A body rewritten whole is not quoted,
 * so the original never lands on the Voice page.
 */
export function editSummary(before: string, after: string): string {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix += 1;
  const removed = a.slice(prefix, a.length - suffix);
  const added = b.slice(prefix, b.length - suffix);
  if (removed.length === 0 && added.length === 0) return "no change";
  const quote = (words: readonly string[]) => clip(words.join(" "), VOICE_QUOTE_MAX);
  const head = `-${removed.length} +${added.length} words`;
  const detail =
    removed.length === a.length
      ? `rewrote it; now "${quote(added)}"`
      : added.length === 0
        ? `cut "${quote(removed)}"`
        : removed.length === 0
          ? `added "${quote(added)}"`
          : `"${quote(removed)}" → "${quote(added)}"`;
  return clip(`${head}: ${detail}`, VOICE_SUMMARY_MAX_LENGTH);
}

/**
 * The page with `lines` added at the end of the section under `heading`
 * (before the next H2), or with the section added at the end when the page
 * has none. Unchanged for no lines.
 */
export function appendUnderHeading(
  body: string,
  heading: string,
  lines: readonly string[],
): string {
  if (lines.length === 0) return body;
  const rows = body.split("\n");
  const start = rows.findIndex((row) => row.trim() === heading);
  if (start < 0) {
    const base = body.trimEnd();
    return `${base ? `${base}\n\n` : ""}${heading}\n\n${lines.join("\n")}\n`;
  }
  const next = rows.findIndex((row, index) => index > start && /^##\s/.test(row));
  const end = next < 0 ? rows.length : next;
  const section = rows.slice(start + 1, end);
  while (section[0]?.trim() === "") section.shift();
  while (section.at(-1)?.trim() === "") section.pop();
  const rebuilt = [...rows.slice(0, start), heading, "", ...section, ...lines, ""];
  if (next >= 0) rebuilt.push(...rows.slice(next));
  return `${rebuilt.join("\n").replace(/\n+$/, "")}\n`;
}

/** One edit of the owner's: the copy the bot proposed and what they made of it. */
export interface VoiceEdit {
  channel: string;
  title: string;
  before: string;
  after: string;
}

/**
 * Notes each edited body on the bot's Voice page, one line per edit, so the
 * next draft sounds more like the owner; shared by card decisions and Feed
 * edits. Quiet when the bot has no ready Space or no Voice page, and when the
 * lines are already there (a replay).
 */
export async function appendVoiceEdit(
  deps: ChatDeps,
  bot: Bot,
  edits: readonly VoiceEdit[],
): Promise<void> {
  if (!bot.templateSpaceId || bot.templateSetup !== "ready" || edits.length === 0) return;
  const team = await deps.repos.teams.findByOwnerId(bot.userId);
  if (!team) return;
  // Found by role: wherever it sits and whatever it is titled.
  const found = await deps.repos.pages.findById(team.id, cmoPageId(bot.templateSpaceId, "voice"));
  const voice = found?.spaceId === bot.templateSpaceId ? found : null;
  if (!voice) return;
  const date = deps.now().toISOString().slice(0, 10);
  const lines = edits
    .map(
      (edit) => `- ${date}: ${edit.channel}/${edit.title}: ${editSummary(edit.before, edit.after)}`,
    )
    .filter((line) => !voice.body.includes(line));
  const body = appendUnderHeading(voice.body, VOICE_LEARNED_HEADING, lines);
  if (body === voice.body) return;
  try {
    await editPage(deps, team.id, { pageId: voice.id, body, author: "bot" });
  } catch (error) {
    // A page gone or edited this instant loses the note, never the decision.
    if (error instanceof PageNotFoundError || error instanceof PageConflictError) return;
    throw error;
  }
  // Every bot in the owner's workspace sees the refresh; no page content is evented.
  await announceSpaceChange(deps, bot.userId, voice.spaceId);
}

/** A card decision's edits, each against the body the card showed, on the Voice page. */
async function learnVoice(
  deps: ChatDeps,
  bot: Bot,
  block: MarketingBlock,
  response: MarketingResponse,
): Promise<void> {
  if (!response.edits) return;
  const { card } = block;
  const originals = new Map(
    (card.type === "drafts" ? card.drafts : card.type === "publish" ? card.items : []).map(
      (entry) => [entry.id, entry],
    ),
  );
  await appendVoiceEdit(
    deps,
    bot,
    response.edits.flatMap((edit) => {
      const original = originals.get(edit.id);
      return original
        ? [
            {
              channel: original.channel,
              title: original.title,
              before: original.body,
              after: edit.body,
            },
          ]
        : [];
    }),
  );
}
