import { createHash } from "node:crypto";
import {
  BROWSER_DAILY_TOTAL,
  CMO_BROWSER_CHANNELS,
  findSocialPlatform,
  isPrivateSocialUrl,
  localDateKey,
  PAGE_BODY_MAX_LENGTH,
  PAGES_PER_SPACE_MAX,
} from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef, AgentToolResult } from "./agent.js";
import { cmoPageId } from "./cmo-structure.js";
import type { Bot, Page } from "./domain.js";
import type { DraftLintBrand } from "./draft-lint.js";
import { lintBrowserCopy } from "./draft-lint.js";
import type { BotLocks } from "./locks.js";
import type { Repos } from "./repos.js";
import { spacesLock } from "./spaces.js";

/** Browser observations are separate from the API delivery ledger and grant no authority. */
export const BROWSER_ACTIVITY_PLATFORMS = CMO_BROWSER_CHANNELS;
export const BROWSER_ACTIVITY_MAX = 128;
export const BROWSER_ACTIVITY_RETENTION_MS = 30 * 86_400_000;
const LIST_MAX = 30;
const FORMAT = "hush-browser-activity-v1";
const HEADER =
  "Browser observations, not independently verified publication receipts. Copy and profile details are hashes; public content links support recovery.\n\n";
const SHA = /^[a-f0-9]{64}$/;
const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Two posts that open with the same eight words within a week read as one template. */
const OPENING_WORDS = 8;
const OPENING_WINDOW_MS = 7 * 86_400_000;
const opening = (content: string): string =>
  content
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, OPENING_WORDS)
    .join(" ");
const Platform = z.enum(BROWSER_ACTIVITY_PLATFORMS);
type Platform = z.infer<typeof Platform>;
const Action = z.enum(["post", "reply", "comment", "reaction", "follow", "moderation"]);
const Status = z.enum(["reserved", "confirmed", "uncertain", "failed"]);
const Observation = z.enum(["visible", "not_found", "not_submitted", "unknown"]);
const Url = z.string().trim().min(1).max(500);
const RecoveryReference = z.strictObject({
  url: Url,
  /** Some networks expose a useful object id even when their permalink names its author. */
  objectId: z.string().min(1).max(100).optional(),
});
const Entry = z.strictObject({
  id: z.string().regex(SHA),
  platform: Platform,
  action: Action,
  contentHash: z.string().regex(SHA),
  targetHash: z.string().regex(SHA),
  runHash: z.string().regex(SHA),
  target: RecoveryReference.optional(),
  checkpoint: z
    .strictObject({ pageId: z.string().min(1).max(64), revision: z.number().int().positive() })
    .optional(),
  /** A post's first words, hashed, so the next post does not open the same way. */
  openingHash: z.string().regex(SHA).optional(),
  /** The community (a subreddit) the action went to, hashed, for the per-community cap. */
  communityHash: z.string().regex(SHA).optional(),
  /** The Discord channel the action went to, hashed, for the gap between messages there. */
  channelHash: z.string().regex(SHA).optional(),
  status: Status,
  attempt: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  observation: Observation.optional(),
  referenceHash: z.string().regex(SHA).optional(),
  reference: RecoveryReference.optional(),
});
type Entry = z.infer<typeof Entry>;
const BlockReason = z.enum(["signed_out", "human_check", "restricted"]);
const Block = z.strictObject({
  reason: BlockReason,
  /** Epoch ms after which the block no longer holds. */
  until: z.number().int().nonnegative(),
});
const Journal = z.strictObject({
  format: z.literal(FORMAT),
  entries: z.array(Entry).max(BROWSER_ACTIVITY_MAX),
  /** Platforms the bot cannot work on right now, and why; each lifts itself after BLOCK_MS. */
  blocked: z.partialRecord(Platform, Block).optional(),
});
export type BrowserBlockReason = z.infer<typeof BlockReason>;
/**
 * When a block set at `now` ends: the owner's next local midnight, so the
 * next day's runs work there again whatever time the block was set.
 */
export function endOfLocalDay(now: Date, timeZone: string): number {
  const at = now.getTime();
  return at - (at % 60_000) + (1440 - minuteOfDay(now, timeZone)) * 60_000;
}
const BLOCK_WORDS: Record<BrowserBlockReason, string> = {
  signed_out: "signed out",
  human_check: "human check",
  restricted: "restricted by the platform",
};
type Journal = z.infer<typeof Journal>;

const SCHEMAS = {
  browser_activity_list: z.strictObject({
    platform: Platform.optional(),
    targetUrl: Url.optional(),
    status: Status.optional(),
    action: Action.optional(),
    /** Only entries updated at or after this instant (ISO 8601). */
    since: z.string().datetime({ offset: true }).optional(),
    offset: z.number().int().min(0).max(BROWSER_ACTIVITY_MAX).default(0),
    limit: z.number().int().min(1).max(LIST_MAX).default(15),
  }),
  browser_activity_begin: z.strictObject({
    platform: Platform,
    action: Action,
    targetUrl: Url.describe(
      "Exact platform destination, without query or fragment; never credentials or a private message",
    ),
    content: z
      .string()
      .trim()
      .min(1)
      .max(8_000)
      .describe(
        "Exact proposed copy, or a short action description. The words of a post, reply or comment are kept on the Browser copy page (handles redacted); other actions are hashed only",
      ),
    checkpointPageId: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        "Saved draft/checkpoint in this product Space, containing the exact content and recovery context. Required for original posts and destinations without an author-free public content link",
      ),
    retryFailed: z
      .boolean()
      .default(false)
      .describe(
        "Only after a recorded failure confirms no submission; never for an uncertain action",
      ),
  }),
  browser_activity_block: z.strictObject({
    platform: Platform,
    reason: BlockReason,
  }),
  browser_activity_record: z.strictObject({
    id: z.string().regex(SHA),
    attempt: z.number().int().positive(),
    status: z.enum(["confirmed", "uncertain", "failed"]),
    observation: Observation,
    referenceUrl: Url.optional().describe(
      "Platform page you actually observed; required for visible or not_found evidence. Public content links are retained without author handles; other references are hashed",
    ),
  }),
} as const;
export type BrowserActivityToolName = keyof typeof SCHEMAS;

export interface BrowserActivityRun {
  botId: string;
  userId: string;
  runId: string;
  /**
   * The platforms the run's saved mandate covers (a browser slot's
   * instruction, read by the executor); absent for an owner's own task in
   * chat, which carries its own instruction. A reservation elsewhere is
   * refused: the schedule text is the authority, not the model's reading of it.
   */
  platforms?: readonly string[];
  /** The owner's zone: the day the caps count in and the clock quiet hours read. UTC when absent. Cadence applies only with `platforms`. */
  timeZone?: string;
  /** Quiet hours as minutes of that day, from the bot's autopilot settings; equal means none. */
  quiet?: { from: number; to: number };
  /** What the copy lint checks against: the Voice page's never-say phrases and the brand. */
  lint?: { neverSay: readonly string[]; brand?: DraftLintBrand };
}
export interface BrowserActivityDeps {
  repos: Pick<Repos, "bots" | "teams" | "spaces" | "pages">;
  locks: BotLocks;
  now: () => Date;
}

export function isBrowserActivityToolName(name: string): name is BrowserActivityToolName {
  return Object.hasOwn(SCHEMAS, name);
}

export function browserActivityToolDefs(): AgentToolDef[] {
  return [
    {
      name: "browser_activity_list",
      description:
        "Read recent browser marketing actions before working. Public content references and scoped checkpoint pages let you recover after a restart; copy and profile targets are hashes. Unresolved entries come first; use status, offset and nextOffset to inspect every page. Filter by platform and targetUrl for a conversation, by action, and by since (ISO time) for what changed after a moment. Reserved or uncertain actions need inspection before anything is sent again. Completed history rolls over when full; inspect the destination for older work. This journal records observations, not API-verified publication or permission.",
      inputSchema: SCHEMAS.browser_activity_list,
    },
    {
      name: "browser_activity_begin",
      description:
        "Reserve one already owner-authorized browser action before submitting it. Act only on sendAllowed:true from this call. An existing reservation, uncertain action or confirmed action returns sendAllowed:false: inspect and reconcile it, never resubmit. Rewriting a reply does not allow another reply to the same target. A lost tool response is also uncertain; call list. The exact text of a post, reply or comment is saved for you on the Browser copy page; pass checkpointPageId only for text you already saved on a product page. Under the campaign's schedule the platform's daily caps, spacing and quiet hours apply, and the copy is linted first. Keeps a rolling bounded history of completed work for at most 30 days and retains every unresolved reservation. Use youtu.be or shorts links for YouTube. This does not authorize posting or bypass Feed approvals.",
      inputSchema: SCHEMAS.browser_activity_begin,
    },
    {
      name: "browser_activity_block",
      description:
        "Mark a platform you cannot work on right now: signed_out (a sign-in page), human_check (a CAPTCHA or verification page) or restricted (the platform limited the account). The journal skips it for the rest of today and the next run's digest says so; your owner's sign-in lifts it. Call it once, then continue with the other platforms; never attempt a human check yourself.",
      inputSchema: SCHEMAS.browser_activity_block,
    },
    {
      name: "browser_activity_record",
      description:
        "Record the outcome for an existing reservation and its exact attempt. confirmed requires visible evidence on a platform page and means browser-observed, not independently API verified. uncertain means submission may have happened: inspect before retrying. failed requires evidence it did not submit or was not found after inspection. Never guess. A later run may reconcile an unresolved action with fresh evidence; record does not send anything.",
      inputSchema: SCHEMAS.browser_activity_record,
    },
  ];
}

const HOSTS: Record<Platform, readonly string[]> = Object.fromEntries(
  BROWSER_ACTIVITY_PLATFORMS.map((platform) => [
    platform,
    findSocialPlatform(platform)?.hosts ?? [],
  ]),
) as Record<Platform, readonly string[]>;

/** Canonical input for hashing only; never displayed as a navigable link. */
function targetKey(platform: Platform, value: string): string | null {
  try {
    const controls = (text: string) =>
      [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
    if (/[\\\s?#]/.test(value) || controls(value)) return null;
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    )
      return null;
    if (!HOSTS[platform].includes(url.hostname)) return null;
    let path = decodeURIComponent(url.pathname).replace(/\/+$/, "") || "/";
    if (/[\\?#]/.test(path) || controls(path)) return null;
    // Sign-in, private-message and account settings destinations are not
    // public marketing work: the same check computer_read applies.
    if (isPrivateSocialUrl(url.href)) return null;
    if (platform === "x") {
      const post = /^\/(?:[^/]+\/status|i\/status)\/(\d+)(?:\/.*)?$/.exec(path);
      if (post) path = `/i/status/${post[1]}`;
    }
    if (platform === "reddit") {
      const thread =
        /^\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+(?:\/(?:comment\/)?([a-z0-9]+))?)?$/i.exec(
          path,
        );
      if (thread)
        path = `/comments/${thread[1]?.toLowerCase()}${thread[2] ? `/_/${thread[2].toLowerCase()}` : ""}`;
    }
    if (platform === "threads") {
      const post = /^\/(?:@[^/]+\/post|t|post)\/([a-zA-Z0-9_-]+)$/.exec(path);
      if (post) path = `/post/${post[1]}`;
    }
    if (platform === "facebook") {
      const post = /^\/[^/]+\/posts\/(\d+)$/.exec(path);
      if (post) path = `/${post[1]}`;
    }
    if (platform === "tiktok") {
      const video = /^\/(?:@[^/]+\/video|player\/v1)\/(\d+)$/.exec(path);
      if (video) path = `/video/${video[1]}`;
    }
    if (platform === "youtube") {
      if (url.hostname === "youtu.be") path = `/video${path}`;
      else path = path.replace(/^\/shorts\//, "/video/");
    }
    return `${platform}:${path}`;
  } catch {
    return null;
  }
}

/** The subreddit an address names ("r/<name>"), lower-cased, or null. */
function communityOf(platform: Platform, rawUrl: string): string | null {
  if (platform !== "reddit") return null;
  try {
    const match = /^\/r\/([A-Za-z0-9_]+)(?:\/|$)/.exec(new URL(rawUrl).pathname);
    return match?.[1] ? `reddit:r/${match[1].toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/**
 * The Discord channel a message addressed to the channel itself goes to, or
 * null: a reply to someone's message answers them, and is not crowding.
 */
function channelOf(platform: Platform, key: string): string | null {
  if (platform !== "discord") return null;
  const match = /^discord:(\/channels\/\d+\/\d+)$/.exec(key);
  return match?.[1] ? `discord:${match[1]}` : null;
}

/** Only content/object links without a person's handle are kept in the journal. */
function contentReference(
  platform: Platform,
  key: string,
): z.infer<typeof RecoveryReference> | undefined {
  const path = key.slice(platform.length + 1);
  if (platform === "x" && /^\/i\/status\/\d+$/.test(path)) return { url: `https://x.com${path}` };
  if (platform === "reddit" && /^\/comments\/[a-z0-9]+(?:\/_\/[a-z0-9]+)?$/.test(path))
    return { url: `https://www.reddit.com${path}` };
  if (platform === "threads" && /^\/post\/[A-Za-z0-9_-]+$/.test(path))
    return { url: `https://www.threads.com/t/${path.split("/")[2]}` };
  if (platform === "instagram" && /^\/(?:p|reel|reels)\/[A-Za-z0-9_-]+$/.test(path))
    return { url: `https://www.instagram.com${path}/` };
  if (
    platform === "linkedin" &&
    /^\/feed\/update\/urn:li:(?:activity|share|ugcPost):\d+$/.test(path)
  )
    return { url: `https://www.linkedin.com${path}/` };
  if (platform === "discord" && /^\/channels\/\d+\/\d+(?:\/\d+)?$/.test(path))
    return { url: `https://discord.com${path}` };
  if (platform === "facebook") {
    if (/^\/groups\/\d+(?:\/posts\/\d+)?$/.test(path))
      return { url: `https://www.facebook.com${path}` };
    const post = /^\/(\d+)$/.exec(path);
    if (post) return { url: `https://www.facebook.com/${post[1]}`, objectId: post[1] };
  }
  if (platform === "tiktok") {
    const video = /^\/video\/(\d+)$/.exec(path);
    if (video) return { url: `https://www.tiktok.com/player/v1/${video[1]}`, objectId: video[1] };
  }
  if (platform === "youtube") {
    const video = /^\/(?:video|shorts)\/([A-Za-z0-9_-]+)$/.exec(path);
    if (video) return { url: `https://youtu.be/${video[1]}` };
  }
  return undefined;
}

function recoveryReference(
  platform: Platform,
  key: string,
): z.infer<typeof RecoveryReference> | undefined {
  const reference = contentReference(platform, key);
  return reference &&
    reference.url.length <= 180 &&
    (!reference.objectId || reference.objectId.length <= 80)
    ? reference
    : undefined;
}

export function browserActivityPageId(spaceId: string): string {
  return hash([FORMAT, spaceId]);
}

/**
 * The page under Social where the journal keeps the exact text of every
 * post, reply and comment it reserved, newest last, so a later run can read
 * what was said (and the owner can too). Code-owned: the Space tools refuse
 * to rewrite it, like the journal.
 */
export function browserCopyPageId(spaceId: string): string {
  return hash([FORMAT, "copy", spaceId]);
}

/** Whether the journal owns this page: its JSON journal or its copy page. */
export function isBrowserActivityOwnedPage(spaceId: string, pageId: string): boolean {
  return pageId === browserActivityPageId(spaceId) || pageId === browserCopyPageId(spaceId);
}

const COPY_TITLE = "Browser copy";
const COPY_HEADER =
  "The words the bot reserved to post and reply from the browser, newest last, each marked sent, not sent or unverified once its outcome is recorded; handles are redacted. Kept by the journal for 30 days; the Space tools do not rewrite it.\n";
/** An entry's heading: "### <UTC stamp> · <platform> · <action> · <place> · ref <id12> · <state>". */
const COPY_HEADING =
  /^### (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · [^\n]* · ref ([0-9a-f]{12}) · ([a-z ]+)$/gm;
const COPY_STATES: Record<z.infer<typeof Status>, string> = {
  reserved: "reserved",
  confirmed: "sent",
  failed: "not sent",
  uncertain: "unverified",
};

/** The page never holds who the words were addressed to: handles and mentions become an ellipsis. */
export function redactHandles(text: string): string {
  return text
    .replace(/(^|[^\w@])@[A-Za-z0-9_.]{1,30}/g, "$1@…")
    .replace(/(^|[^\w/])u\/[A-Za-z0-9_-]{2,30}/g, "$1u/…")
    .replace(/<@[!&]?\d+>/g, "<@…>");
}

/** The page's entries in order, each from its heading to the next; anything else is dropped. */
function copyEntries(body: string | null): { stamp: string; ref: string; text: string }[] {
  if (!body) return [];
  const headings = [...body.matchAll(COPY_HEADING)];
  return headings.map((match, index) => ({
    stamp: match[1] ?? "",
    ref: match[2] ?? "",
    text: body.slice(match.index ?? 0, headings[index + 1]?.index ?? body.length).trimEnd(),
  }));
}

function renderCopy(entries: readonly { text: string }[]): string {
  return `${COPY_HEADER}${entries.map((entry) => `\n${entry.text}\n`).join("")}`;
}

/**
 * The copy page's body with one more entry, reserved: a dated heading naming
 * the platform, the action, the public place (never a handle) and the
 * journal entry it belongs to, then the words with handles redacted.
 * Entries past the retention horizon go, then the oldest give way to the
 * page's length limit.
 */
function appendCopy(
  body: string | null,
  entry: {
    at: Date;
    platform: string;
    action: string;
    place: string;
    ref: string;
    content: string;
  },
): string {
  const stamp = entry.at.toISOString().slice(0, 16).replace("T", " ");
  const horizon = entry.at.getTime() - BROWSER_ACTIVITY_RETENTION_MS;
  let entries = copyEntries(body).filter(
    (existing) => Date.parse(`${existing.stamp.replace(" ", "T")}:00.000Z`) >= horizon,
  );
  entries.push({
    stamp,
    ref: entry.ref,
    text: `### ${stamp} · ${entry.platform} · ${entry.action} · ${entry.place} · ref ${entry.ref} · ${COPY_STATES.reserved}\n\n${redactHandles(entry.content.trim())}`,
  });
  let rendered = renderCopy(entries);
  while (rendered.length > PAGE_BODY_MAX_LENGTH && entries.length > 1) {
    entries = entries.slice(1);
    rendered = renderCopy(entries);
  }
  return rendered;
}

/** The copy page's body with one entry's state changed, or null when the entry is not there. */
function markCopy(body: string, ref: string, status: z.infer<typeof Status>): string | null {
  const entries = copyEntries(body);
  const found = entries.find((entry) => entry.ref === ref);
  if (!found) return null;
  found.text = found.text.replace(
    / · ref ([0-9a-f]{12}) · [a-z ]+(?=\n|$)/,
    ` · ref $1 · ${COPY_STATES[status]}`,
  );
  return renderCopy(entries);
}

export type BrowserActivityEntry = Entry;
export type BrowserBlock = { platform: Platform; reason: BrowserBlockReason; until: number };

/** The platforms a journal says are blocked at `now`, oldest block first; none for an unreadable journal. */
export function currentBlocks(
  journal: {
    blocked?: Partial<Record<string, { reason: BrowserBlockReason; until: number }>>;
  } | null,
  now: Date,
): BrowserBlock[] {
  const at = now.getTime();
  return Object.entries(journal?.blocked ?? {})
    .flatMap(([platform, block]) =>
      block && block.until > at && BROWSER_ACTIVITY_PLATFORMS.includes(platform as Platform)
        ? [{ platform: platform as Platform, reason: block.reason, until: block.until }]
        : [],
    )
    .sort((a, b) => a.until - b.until);
}

/** A blocked platform as the digest and the tools say it: "threads signed out until 10:07". */
export function blockWords(block: BrowserBlock, timeZone: string): string {
  const until = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(block.until));
  return `${block.platform} ${BLOCK_WORDS[block.reason]} until ${until}`;
}

/**
 * The journal's current blocks for a bot, read only (the digest, the owner's
 * sign-in). Empty when the bot has no ready CMO Space or no journal.
 */
export async function browserActivityBlocks(
  deps: { repos: Pick<Repos, "bots" | "teams" | "pages"> },
  botId: string,
  now: Date,
): Promise<BrowserBlock[]> {
  const journal = await readJournalFor(deps, botId);
  return currentBlocks(journal, now);
}

async function readJournalFor(
  deps: { repos: Pick<Repos, "bots" | "teams" | "pages"> },
  botId: string,
): Promise<Journal | null> {
  const bot = await deps.repos.bots.findById(botId);
  if (!bot) return null;
  const root = bot.parentBotId ? await deps.repos.bots.findById(bot.parentBotId) : bot;
  if (
    !root ||
    root.parentBotId ||
    root.templateId !== "cmo" ||
    root.templateSetup !== "ready" ||
    !root.templateSpaceId
  )
    return null;
  const team = await deps.repos.teams.findByOwnerId(root.userId);
  if (!team) return null;
  const page = await deps.repos.pages.findById(
    team.id,
    browserActivityPageId(root.templateSpaceId),
  );
  if (page && page.spaceId !== root.templateSpaceId) return null;
  return readJournal(page);
}

/**
 * The product journal's entries, read only, for the run digest: the bot's
 * (or its root's) CMO Space page as it stands, empty when none was written
 * yet, null when the bot has no ready CMO Space or the page is unreadable.
 * No lock: a digest reads a snapshot and the tools re-read under theirs.
 */
export async function browserActivityEntries(
  deps: { repos: Pick<Repos, "bots" | "teams" | "pages"> },
  botId: string,
): Promise<BrowserActivityEntry[] | null> {
  return (await readJournalFor(deps, botId))?.entries ?? null;
}

function text(value: unknown): AgentToolResult {
  return {
    parts: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  };
}
function failure(message: string): AgentToolResult {
  return { ...text(message), isError: true };
}

function readJournal(page: Page | null): Journal | null {
  if (!page) return { format: FORMAT, entries: [] };
  if (page.body.length > PAGE_BODY_MAX_LENGTH || !page.body.startsWith(HEADER)) return null;
  const match = /^```json\n([\s\S]*)\n```\n?$/.exec(page.body.slice(HEADER.length));
  if (!match?.[1]) return null;
  try {
    const parsed = Journal.safeParse(JSON.parse(match[1]));
    if (
      !parsed.success ||
      new Set(parsed.data.entries.map((entry) => entry.id)).size !== parsed.data.entries.length
    )
      return null;
    for (const entry of parsed.data.entries) {
      if (entry.updatedAt < entry.createdAt) return null;
      if (entry.status === "confirmed" && (entry.observation !== "visible" || !entry.referenceHash))
        return null;
      if (
        entry.status === "failed" &&
        entry.observation !== "not_found" &&
        entry.observation !== "not_submitted"
      )
        return null;
      if (entry.observation === "not_found" && !entry.referenceHash) return null;
      for (const reference of [entry.target, entry.reference]) {
        if (!reference) continue;
        const key = targetKey(entry.platform, reference.url);
        if (!key || recoveryReference(entry.platform, key)?.url !== reference.url) return null;
      }
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function bodyFor(journal: Journal): string {
  return `${HEADER}\`\`\`json\n${JSON.stringify(journal)}\n\`\`\`\n`;
}

function rollCompleted(journal: Journal, keepId?: string): boolean {
  const oldest = journal.entries
    .filter(
      (entry) => entry.id !== keepId && (entry.status === "confirmed" || entry.status === "failed"),
    )
    .sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))[0];
  if (!oldest) return false;
  journal.entries = journal.entries.filter((entry) => entry.id !== oldest.id);
  return true;
}

/** Only the current owned CMO root determines the product journal, including for child tasks. */
async function scope(deps: BrowserActivityDeps, run: BrowserActivityRun): Promise<Bot | null> {
  const bot = await deps.repos.bots.findById(run.botId);
  if (!bot || bot.userId !== run.userId) return null;
  const root = bot.parentBotId ? await deps.repos.bots.findById(bot.parentBotId) : bot;
  if (
    !root ||
    root.userId !== run.userId ||
    root.parentBotId ||
    root.templateId !== "cmo" ||
    root.templateSetup !== "ready" ||
    !root.templateSpaceId
  )
    return null;
  return root;
}

type CadenceGroup = "posts" | "replies" | "reactions" | "follows";
const CADENCE_GROUP: Record<z.infer<typeof Action>, CadenceGroup | null> = {
  post: "posts",
  reply: "replies",
  comment: "replies",
  reaction: "reactions",
  follow: "follows",
  moderation: null,
};

/** The wall clock's minute of the day in `zone`, 0..1439. */
function minuteOfDay(at: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return (part("hour") % 24) * 60 + part("minute");
}

function clock(minute: number): string {
  const whole = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/** Whether `minute` falls in the quiet range, which may wrap midnight; an empty range never does. */
export function inQuietHours(minute: number, quiet: { from: number; to: number }): boolean {
  if (quiet.from === quiet.to) return false;
  return quiet.from < quiet.to
    ? minute >= quiet.from && minute < quiet.to
    : minute >= quiet.from || minute < quiet.to;
}

/**
 * Why the platform's cadence refuses this action now, or null: the day's
 * cap for its kind (counted over reserved, uncertain and confirmed entries
 * in the owner's day), the gap since the platform's last original post, and
 * the owner's quiet hours (moderation excepted). The platform's data decides;
 * the model only hears the rule it met.
 */
export function cadenceRefusal(
  entries: readonly Entry[],
  action: {
    platform: Platform;
    action: z.infer<typeof Action>;
    communityHash?: string;
    channelHash?: string;
  },
  now: Date,
  run: Pick<BrowserActivityRun, "timeZone" | "quiet">,
): string | null {
  const platform = findSocialPlatform(action.platform);
  if (!platform) return null;
  const zone = run.timeZone ?? "UTC";
  const today = localDateKey(now, zone);
  const isToday = (entry: Entry) => localDateKey(new Date(entry.createdAt), zone) === today;
  const writes = new Set(["post", "reply", "comment"]);
  const live = entries.filter(
    (entry) => entry.platform === action.platform && entry.status !== "failed",
  );
  const group = CADENCE_GROUP[action.action];
  if (group) {
    const cap = platform.cadence[group];
    if (cap === 0) return `No ${group} on ${platform.name} under this campaign.`;
    const used = live.filter(
      (entry) => CADENCE_GROUP[entry.action] === group && isToday(entry),
    ).length;
    if (used >= cap)
      return `${platform.name} allows ${cap} ${group} a day under this campaign; ${used} ${used === 1 ? "is" : "are"} already reserved or sent today. Do something else there, or move on.`;
  }
  if (writes.has(action.action)) {
    const total = entries.filter(
      (entry) => entry.status !== "failed" && writes.has(entry.action) && isToday(entry),
    ).length;
    if (total >= BROWSER_DAILY_TOTAL)
      return `The campaign's ${BROWSER_DAILY_TOTAL} posts and replies for today are used across its platforms. Record what you did and end the run.`;
    const perCommunity = platform.cadence.perCommunity;
    if (perCommunity !== undefined && action.communityHash) {
      const there = live.filter(
        (entry) =>
          writes.has(entry.action) &&
          entry.communityHash === action.communityHash &&
          isToday(entry),
      ).length;
      if (there >= perCommunity)
        return `One community a day on ${platform.name}: ${there} ${there === 1 ? "post or comment" : "posts or comments"} already went to this one today. Choose another community, or wait until tomorrow.`;
    }
    const channelGap = platform.cadence.channelGapMinutes;
    if (channelGap !== undefined && channelGap > 0 && action.channelHash) {
      const last = Math.max(
        0,
        ...live
          .filter((entry) => writes.has(entry.action) && entry.channelHash === action.channelHash)
          .map((entry) => entry.createdAt),
      );
      const wait = last + channelGap * 60_000 - now.getTime();
      if (last > 0 && wait > 0)
        return `Wait ${Math.ceil(wait / 60_000)} min before another message in this ${platform.name} channel, so the room is not all you. Another channel is fine meanwhile.`;
    }
  }
  if (action.action === "post" && platform.cadence.gapMinutes > 0) {
    const last = Math.max(
      0,
      ...live.filter((entry) => entry.action === "post").map((entry) => entry.createdAt),
    );
    const wait = last + platform.cadence.gapMinutes * 60_000 - now.getTime();
    if (last > 0 && wait > 0)
      return `Wait ${Math.ceil(wait / 60_000)} min before another ${platform.name} post; the last was reserved ${Math.round((now.getTime() - last) / 60_000)} min ago. Replies and comments are fine meanwhile.`;
  }
  if (run.quiet && action.action !== "moderation") {
    const minute = minuteOfDay(now, zone);
    if (inQuietHours(minute, run.quiet))
      return `Quiet hours until ${clock(run.quiet.to)} in your owner's zone; nothing goes out before then.`;
  }
  return null;
}

/**
 * The owner signed in to a platform on the bot's computer: its block lifts
 * at once, so the next run works there again. Quiet when there is no
 * journal, no block, or the page moved; a lost compare-and-set leaves the
 * block to expire on its own.
 */
export async function unblockPlatform(
  deps: BrowserActivityDeps,
  input: { userId: string; botId: string; platform: string },
): Promise<boolean> {
  const bot = await deps.repos.bots.findById(input.botId);
  if (!bot || bot.userId !== input.userId) return false;
  const root = bot.parentBotId ? await deps.repos.bots.findById(bot.parentBotId) : bot;
  if (!root?.templateSpaceId || root.templateSetup !== "ready" || root.templateId !== "cmo")
    return false;
  const team = await deps.repos.teams.findByOwnerId(root.userId);
  if (!team) return false;
  const spaceId = root.templateSpaceId;
  return deps.locks.withLock(spacesLock(team.id), async () => {
    const page = await deps.repos.pages.findById(team.id, browserActivityPageId(spaceId));
    if (!page || page.spaceId !== spaceId) return false;
    const journal = readJournal(page);
    if (!journal?.blocked || !(input.platform in journal.blocked)) return false;
    const { [input.platform as Platform]: _lifted, ...rest } = journal.blocked;
    const next: Journal = { ...journal, blocked: Object.keys(rest).length ? rest : undefined };
    if (next.blocked === undefined) delete next.blocked;
    const now = deps.now();
    const saved = await deps.repos.pages.update(
      {
        ...page,
        body: bodyFor(next),
        revision: page.revision + 1,
        updatedBy: "bot",
        updatedAt: now,
      },
      page.revision,
    );
    return Boolean(saved);
  });
}

/** Validates every mutation, serializes with page edits, and uses the page revision CAS. Never logs or calls a provider. */
export async function executeBrowserActivityTool(
  deps: BrowserActivityDeps,
  run: BrowserActivityRun,
  name: BrowserActivityToolName,
  input: unknown,
): Promise<AgentToolResult> {
  if (!isBrowserActivityToolName(name)) return failure("Unknown browser activity tool.");
  const parsed = SCHEMAS[name].safeParse(input ?? {});
  if (!parsed.success) return failure("Invalid browser activity input.");
  try {
    const root = await scope(deps, run);
    if (!root?.templateSpaceId) return failure("The product workspace is unavailable.");
    const team = await deps.repos.teams.findByOwnerId(run.userId);
    if (!team || team.ownerId !== run.userId)
      return failure("The product workspace is unavailable.");
    const spaceId = root.templateSpaceId;
    return await deps.locks.withLock(spacesLock(team.id), async () => {
      const currentRoot = await scope(deps, run);
      if (currentRoot?.id !== root.id || currentRoot.templateSpaceId !== spaceId)
        return failure("The product workspace changed. Read it again.");
      const space = await deps.repos.spaces.findById(team.id, spaceId);
      const parentId = cmoPageId(spaceId, "social");
      const parent = await deps.repos.pages.findById(team.id, parentId);
      if (
        !space ||
        space.teamId !== team.id ||
        !parent ||
        parent.spaceId !== spaceId ||
        parent.teamId !== team.id
      )
        return failure(
          "The product Social page is unavailable. Restore the workspace before acting.",
        );
      const pageId = browserActivityPageId(spaceId);
      const page = await deps.repos.pages.findById(team.id, pageId);
      if (
        page &&
        (page.spaceId !== spaceId || page.teamId !== team.id || page.parentId !== parentId)
      )
        return failure("The browser activity page changed location. Restore it before acting.");
      const journal = readJournal(page);
      if (!journal)
        return failure(
          "The browser activity journal was changed or is unreadable. Reconcile it before sending anything; it was not overwritten.",
        );
      if (name === "browser_activity_list") {
        const data = parsed.data as z.infer<typeof SCHEMAS.browser_activity_list>;
        if (data.targetUrl && !data.platform) return failure("A target filter needs its platform.");
        const key =
          data.targetUrl && data.platform ? targetKey(data.platform, data.targetUrl) : undefined;
        if (key === null)
          return failure(
            "Use an https platform URL without credentials, query, fragment or a private-message destination.",
          );
        const targetHash = key === undefined ? undefined : hash(key);
        const unresolved = (entry: Entry) =>
          entry.status === "reserved" || entry.status === "uncertain" ? 0 : 1;
        const sinceMs = data.since ? Date.parse(data.since) : undefined;
        const entries = journal.entries
          .filter(
            (entry) =>
              (!data.platform || entry.platform === data.platform) &&
              (!targetHash || entry.targetHash === targetHash) &&
              (!data.status || entry.status === data.status) &&
              (!data.action || entry.action === data.action) &&
              (sinceMs === undefined || entry.updatedAt >= sinceMs),
          )
          .sort(
            (a, b) =>
              unresolved(a) - unresolved(b) ||
              b.updatedAt - a.updatedAt ||
              a.id.localeCompare(b.id),
          );
        const completed = journal.entries.filter(
          (entry) => entry.status === "confirmed" || entry.status === "failed",
        );
        return text({
          evidence: "browser_observed_not_api_verified",
          entries: entries.slice(data.offset, data.offset + data.limit),
          total: entries.length,
          completedHistorySince: completed.length
            ? new Date(Math.min(...completed.map((entry) => entry.createdAt))).toISOString()
            : null,
          history:
            "Completed history is bounded and may omit older work. Inspect the destination before a new action; unresolved reservations never expire.",
          ...(data.offset + data.limit < entries.length
            ? { nextOffset: data.offset + data.limit }
            : {}),
        });
      }
      const now = deps.now();
      const at = now.getTime();
      let result: unknown;
      let recordedId: string | undefined;
      // The copy page's write for a reservation, and its mark for a record:
      // both after the journal's checks, around its save.
      let copyWrite: (() => Promise<boolean>) | undefined;
      let copyMark: { ref: string; status: z.infer<typeof Status> } | undefined;
      // Blocks that ran out are gone from the page at the next write.
      const blocks = currentBlocks(journal, now);
      if (journal.blocked) {
        journal.blocked = Object.fromEntries(
          blocks.map((block) => [block.platform, { reason: block.reason, until: block.until }]),
        );
        if (Object.keys(journal.blocked).length === 0) delete journal.blocked;
      }
      if (name === "browser_activity_block") {
        const data = parsed.data as z.infer<typeof SCHEMAS.browser_activity_block>;
        const until = endOfLocalDay(now, run.timeZone ?? "UTC");
        journal.blocked = { ...journal.blocked, [data.platform]: { reason: data.reason, until } };
        result = {
          blocked: blockWords(
            { platform: data.platform, reason: data.reason, until },
            run.timeZone ?? "UTC",
          ),
          next: "Continue with the other platforms. Your owner's sign-in lifts a signed-out block; a human check and a restriction lift tomorrow.",
        };
      } else if (name === "browser_activity_begin") {
        const data = parsed.data as z.infer<typeof SCHEMAS.browser_activity_begin>;
        const held = blocks.find((block) => block.platform === data.platform);
        if (held)
          return text({
            sendAllowed: false,
            reason: "blocked",
            next: `${blockWords(held, run.timeZone ?? "UTC")}: skip it this run. Nothing was reserved.`,
          });
        if (run.platforms && !run.platforms.includes(data.platform))
          return failure(
            run.platforms.length > 0
              ? `Your owner's campaign covers ${run.platforms.join(", ")} only; ${data.platform} is not selected. Nothing was reserved; do not submit there.`
              : "This schedule authorizes no browser publishing. Nothing was reserved; do not submit.",
          );
        const key = targetKey(data.platform, data.targetUrl);
        if (!key)
          return failure(
            "Use an https platform URL without credentials, query, fragment or a private-message destination.",
          );
        const lint = lintBrowserCopy({
          platform: data.platform,
          action: data.action,
          content: data.content,
          voice: { neverSay: run.lint?.neverSay ?? [] },
          ...(run.lint?.brand ? { brand: run.lint.brand } : {}),
        });
        if (!lint.ok)
          return failure(
            `The copy needs a change before it is reserved; nothing was sent:\n${lint.reasons.map((reason) => `- ${reason}`).join("\n")}`,
          );
        const targetHash = hash(key);
        const contentHash = hash(
          data.content.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase(),
        );
        // A reply's identity is its target, so a second reply there is a
        // duplicate; an original post or a moderation step is its content; a
        // Discord channel is a place where many conversations happen, so a
        // reply addressed to the channel (no message link) is its content too.
        const channelLevel =
          data.platform === "discord" && /^discord:\/channels\/\d+\/\d+$/.test(key);
        const id = hash([
          data.platform,
          data.action,
          targetHash,
          data.action === "post" || data.action === "moderation" || channelLevel
            ? contentHash
            : null,
        ]);
        // A channel-level Discord reply journaled before replies there were
        // told apart by their words carries the older id; while it is
        // unresolved it still stands in the way of a resend.
        const legacyId = channelLevel ? hash([data.platform, data.action, targetHash, null]) : null;
        const previous =
          journal.entries.find((entry) => entry.id === id) ??
          journal.entries.find(
            (entry) =>
              entry.id === legacyId &&
              (entry.status === "reserved" || entry.status === "uncertain"),
          );
        if (previous && (previous.status !== "failed" || !data.retryFailed))
          return text({
            sendAllowed: false,
            entry: previous,
            next:
              previous.status === "failed"
                ? "Inspect the destination; retryFailed is allowed only when the recorded failure proves nothing was submitted."
                : "Do not send again. Inspect the destination and reconcile this reservation with browser_activity_record.",
          });
        // The campaign's cadence paces its mandate runs; an owner's own task
        // in chat says what it wants done, and is still journaled and linted.
        const community = communityOf(data.platform, data.targetUrl);
        if (
          run.platforms &&
          data.platform === "reddit" &&
          (data.action === "post" || data.action === "reply" || data.action === "comment") &&
          !community
        )
          return failure(
            "Use the thread's full address with its subreddit (https://www.reddit.com/r/<name>/comments/<id>/...) or the subreddit's submit page, so the one-a-day rule per subreddit can apply. Nothing was reserved.",
          );
        const communityHash = community ? hash(community) : undefined;
        const channel = channelOf(data.platform, key);
        const channelHash = channel ? hash(channel) : undefined;
        // The same words to a second conversation read as a template, and
        // platforms treat them as spam: one reply, one place.
        if (data.action === "reply" || data.action === "comment") {
          const elsewhere = journal.entries.find(
            (entry) =>
              entry.platform === data.platform &&
              (entry.action === "reply" || entry.action === "comment") &&
              entry.status !== "failed" &&
              entry.contentHash === contentHash &&
              entry.targetHash !== targetHash &&
              entry.createdAt >= at - OPENING_WINDOW_MS,
          );
          if (elsewhere)
            return failure(
              "You already said this in another conversation this week. Write a reply for this one, or leave it.",
            );
        }
        const openingHash = data.action === "post" ? hash(opening(data.content)) : undefined;
        if (openingHash) {
          const echoed = journal.entries.find(
            (entry) =>
              entry.platform === data.platform &&
              entry.action === "post" &&
              entry.status !== "failed" &&
              entry.openingHash === openingHash &&
              entry.createdAt >= at - OPENING_WINDOW_MS,
          );
          if (echoed)
            return failure(
              `A ${data.platform} post from the last week opens with the same words. Start this one differently; a repeated opening reads as a template.`,
            );
        }
        const paced = run.platforms
          ? cadenceRefusal(journal.entries, { ...data, communityHash, channelHash }, now, run)
          : null;
        if (paced)
          return text({
            sendAllowed: false,
            reason: "cadence",
            next: `${paced} Nothing was reserved; do not submit.`,
          });
        const target = recoveryReference(data.platform, key);
        const checkpointPage = data.checkpointPageId
          ? await deps.repos.pages.findById(team.id, data.checkpointPageId)
          : null;
        if (
          data.checkpointPageId &&
          (!checkpointPage ||
            checkpointPage.spaceId !== spaceId ||
            checkpointPage.id === pageId ||
            !checkpointPage.body.includes(data.content))
        )
          return failure(
            "The checkpoint must be a saved page in this product Space containing the exact proposed content. Read or save it before acting.",
          );
        // The journal keeps the words itself: an original post, a reply or a
        // comment without a checkpoint of the model's own lands on the copy
        // page, which then is the reservation's checkpoint. Other actions
        // without a public link still need the model's own page.
        let copied: { pageId: string; revision: number } | undefined;
        const writesCopy =
          !checkpointPage &&
          (data.action === "post" || data.action === "reply" || data.action === "comment");
        if (writesCopy) {
          const copyId = browserCopyPageId(spaceId);
          const existing = await deps.repos.pages.findById(team.id, copyId);
          if (
            existing &&
            (existing.spaceId !== spaceId ||
              existing.teamId !== team.id ||
              existing.parentId !== parentId)
          )
            return failure("The browser copy page changed location. Restore it before acting.");
          const place =
            data.action === "post"
              ? "compose"
              : (target?.url ?? `${data.platform} (no public link)`);
          const body = appendCopy(existing?.body ?? null, {
            at: now,
            platform: data.platform,
            action: data.action,
            place,
            ref: id.slice(0, 12),
            content: data.content,
          });
          copied = { pageId: copyId, revision: existing ? existing.revision + 1 : 1 };
          // Written once the journal is known to take the reservation, so a
          // refused one leaves no words behind.
          copyWrite = async () => {
            if (existing) {
              return Boolean(
                await deps.repos.pages.update(
                  {
                    ...existing,
                    body,
                    revision: existing.revision + 1,
                    updatedBy: "bot",
                    updatedAt: now,
                  },
                  existing.revision,
                ),
              );
            }
            if ((await deps.repos.pages.countBySpace(team.id, spaceId)) >= PAGES_PER_SPACE_MAX)
              return false;
            const siblings = (await deps.repos.pages.listBySpace(team.id, spaceId)).filter(
              (candidate) => candidate.parentId === parentId,
            );
            await deps.repos.pages.create({
              id: copyId,
              teamId: team.id,
              spaceId,
              parentId,
              title: COPY_TITLE,
              body,
              position: Math.max(-1, ...siblings.map((candidate) => candidate.position)) + 1,
              revision: 1,
              updatedBy: "bot",
              createdAt: now,
              updatedAt: now,
            });
            return true;
          };
        }
        if (!target && !checkpointPage && !copied)
          return failure(
            "Save the exact copy and destination recovery context to a product checkpoint page first, then provide checkpointPageId. Do not submit without a recoverable reservation.",
          );
        // Unresolved submissions never age out. Completed history has an explicit 30-day horizon.
        journal.entries = journal.entries.filter(
          (entry) =>
            entry.status === "reserved" ||
            entry.status === "uncertain" ||
            entry.updatedAt >= at - BROWSER_ACTIVITY_RETENTION_MS ||
            entry.id === id,
        );
        if (!previous && journal.entries.length >= BROWSER_ACTIVITY_MAX) {
          if (!rollCompleted(journal))
            return failure(
              "The browser activity journal is full of unresolved actions. Reconcile them before sending anything new.",
            );
        }
        const entry: Entry = {
          id,
          platform: data.platform,
          action: data.action,
          targetHash,
          contentHash,
          runHash: hash(run.runId),
          ...(target ? { target } : {}),
          ...(checkpointPage
            ? { checkpoint: { pageId: checkpointPage.id, revision: checkpointPage.revision } }
            : copied
              ? { checkpoint: copied }
              : {}),
          ...(openingHash ? { openingHash } : {}),
          ...(communityHash ? { communityHash } : {}),
          ...(channelHash ? { channelHash } : {}),
          status: "reserved",
          attempt: (previous?.attempt ?? 0) + 1,
          // A retry is a new send: caps and gaps count it when it goes out.
          createdAt: at,
          updatedAt: at,
        };
        journal.entries = [...journal.entries.filter((row) => row.id !== id), entry];
        result = {
          sendAllowed: true,
          entry,
          next: "Submit once within the owner's task, then record the observed outcome for this exact attempt. If submission is uncertain, inspect instead of retrying.",
        };
      } else if (name === "browser_activity_record") {
        const data = parsed.data as z.infer<typeof SCHEMAS.browser_activity_record>;
        const entry = journal.entries.find((row) => row.id === data.id);
        if (!entry)
          return failure("Reservation not found. Do not invent a receipt or submit again.");
        if (entry.attempt !== data.attempt)
          return failure("That reservation attempt changed. Read the journal before acting.");
        const key = data.referenceUrl ? targetKey(entry.platform, data.referenceUrl) : undefined;
        if (key === null)
          return failure(
            "The observed reference must be an https URL on the same platform without credentials, query or fragment.",
          );
        if (data.status === "confirmed" && (data.observation !== "visible" || !key))
          return failure(
            "Confirmation needs visible browser evidence and the platform page actually observed.",
          );
        if (data.status === "uncertain" && data.observation !== "unknown")
          return failure("Use unknown for an uncertain submission.");
        if (
          data.status === "failed" &&
          data.observation !== "not_found" &&
          data.observation !== "not_submitted"
        )
          return failure(
            "Failure requires evidence that the action was not submitted or was not found after inspection.",
          );
        if (data.observation === "not_found" && !key)
          return failure("A not-found observation needs the platform page inspected.");
        if (
          entry.status === "uncertain" &&
          data.status === "failed" &&
          data.observation !== "not_found"
        )
          return failure(
            "Inspect the destination before resolving an uncertain submission as failed.",
          );
        if (
          entry.status === "reserved" &&
          entry.runHash !== hash(run.runId) &&
          data.status === "failed" &&
          data.observation !== "not_found"
        )
          return failure(
            "This reservation survived an earlier run. Inspect the destination and record not_found evidence before resolving it as failed.",
          );
        const referenceHash = key ? hash(key) : undefined;
        const reference = key ? recoveryReference(entry.platform, key) : undefined;
        if (
          data.status === "confirmed" &&
          ["post", "reply", "comment"].includes(entry.action) &&
          !reference
        )
          return failure(
            "Confirmation needs the public content permalink or the Discord channel/message actually observed, not a platform home or profile page.",
          );
        if (entry.status === "confirmed" || entry.status === "failed") {
          if (
            entry.status === data.status &&
            entry.observation === data.observation &&
            entry.referenceHash === referenceHash
          )
            return text({ entry, evidence: "browser_observed_not_api_verified" });
          return failure("That attempt already has a completed outcome. It cannot be rewritten.");
        }
        const { referenceHash: _oldReference, reference: _oldRecovery, ...rest } = entry;
        const updated: Entry = {
          ...rest,
          status: data.status,
          observation: data.observation,
          ...(referenceHash ? { referenceHash } : {}),
          ...(reference ? { reference } : {}),
          updatedAt: at,
        };
        journal.entries = journal.entries.map((row) => (row.id === data.id ? updated : row));
        recordedId = updated.id;
        if (entry.checkpoint?.pageId === browserCopyPageId(spaceId))
          copyMark = { ref: entry.id.slice(0, 12), status: data.status };
        result = { entry: updated, evidence: "browser_observed_not_api_verified" };
      }
      let body = bodyFor(journal);
      while (body.length > PAGE_BODY_MAX_LENGTH) {
        if (!rollCompleted(journal, recordedId))
          return failure(
            "The browser activity journal is full of unresolved actions. Reconcile them before sending anything new.",
          );
        body = bodyFor(journal);
      }
      if (copyWrite && !(await copyWrite()))
        return failure(
          "The browser copy page changed or the workspace is full. Nothing was reserved; read the journal again before acting.",
        );
      if (page) {
        const saved = await deps.repos.pages.update(
          { ...page, body, revision: page.revision + 1, updatedBy: "bot", updatedAt: now },
          page.revision,
        );
        if (!saved)
          return failure(
            "The browser activity journal changed during the save. Read it again; do not send.",
          );
      } else {
        if ((await deps.repos.pages.countBySpace(team.id, spaceId)) >= PAGES_PER_SPACE_MAX)
          return failure("The product workspace is full. Do not send.");
        const siblings = (await deps.repos.pages.listBySpace(team.id, spaceId)).filter(
          (candidate) => candidate.parentId === parentId,
        );
        await deps.repos.pages.create({
          id: pageId,
          teamId: team.id,
          spaceId,
          parentId,
          title: "Browser activity",
          body,
          position: Math.max(-1, ...siblings.map((candidate) => candidate.position)) + 1,
          revision: 1,
          updatedBy: "bot",
          createdAt: now,
          updatedAt: now,
        });
      }
      if (copyMark) {
        // Best effort: the journal holds the outcome; the page only mirrors it.
        const copy = await deps.repos.pages
          .findById(team.id, browserCopyPageId(spaceId))
          .catch(() => null);
        const marked = copy ? markCopy(copy.body, copyMark.ref, copyMark.status) : null;
        if (copy && marked && marked !== copy.body)
          await deps.repos.pages
            .update(
              {
                ...copy,
                body: marked,
                revision: copy.revision + 1,
                updatedBy: "bot",
                updatedAt: now,
              },
              copy.revision,
            )
            .catch(() => null);
      }
      return text(result);
    });
  } catch {
    return failure(
      "Browser activity could not be saved. Do not send or retry a submission; read the journal and inspect the destination first.",
    );
  }
}
