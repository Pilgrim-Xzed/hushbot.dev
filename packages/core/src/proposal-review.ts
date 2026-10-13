import type { MarketingCard } from "@hush/contracts";
import type { Critic, CriticItem, CriticVerdict } from "./critic.js";
import { criticItemsOf, criticKey, criticReadsWhole } from "./critic.js";
import type { DraftLintBrand, DraftLintVoice } from "./draft-lint.js";
import { lintMarketingCard } from "./draft-lint.js";
import { bodySimilarity, PROPOSE_DUPLICATE_SIMILARITY } from "./item-tools.js";

/**
 * The checks publish copy passes before it reaches the owner, whether the bot
 * presents it on a card in chat or proposes it into the Feed from a scheduled
 * run: the deterministic lint first, then the critic, once per copy. Every
 * reason goes to the model only, never into an event or a log.
 */
export type PublishCard = Extract<MarketingCard, { type: "publish" }>;

export interface ProposalReviewContext {
  /** The Voice page's never-say phrases. */
  voice: DraftLintVoice;
  /** The brief's supported claims; absent, figures go unchecked. */
  facts?: readonly string[];
  /** The product and site host Reddit copy must disclose working on. */
  brand?: DraftLintBrand;
  /** The brief's summary digest, for the critic. */
  brief?: string;
  /** The Voice page's learned lines, read only when the critic runs. */
  learned: () => Promise<string[]>;
  /** What the model does next: present the card again, or propose again. */
  again: "present" | "propose";
  signal: AbortSignal;
}

/**
 * The copy may go on (`ok`), or why not. `sure` is the one source of "the
 * critic vouched for it" (A§6.2): an explicit PASS to this copy in this run,
 * on copy it read whole (`criticReadsWhole`), every body under
 * PROPOSE_DUPLICATE_SIMILARITY to each body the critic flagged in this run.
 * Only `sure` copy may go out under autopilot; the rest waits for the owner
 * ("Check this").
 */
export type ProposalReview = { ok: true; sure: boolean } | { ok: false; error: string };

/** What one run's critic said, kept for the run: each copy is judged once. */
export interface CriticMemory {
  /** The critic's verdict on each copy it read this run, by `criticKey`. */
  verdicts: Map<string, CriticVerdict["verdict"]>;
  /** Every body the critic flagged this run. */
  flagged: string[];
}

export function createCriticMemory(): CriticMemory {
  return { verdicts: new Map(), flagged: [] };
}

const bullets = (reasons: readonly string[]) => reasons.map((reason) => `- ${reason}`).join("\n");

/**
 * Whether the critic's verdict vouches for the items: an explicit PASS, on
 * copy it read whole, every item unlike each copy it flagged this run.
 */
function vouched(
  verdict: CriticVerdict["verdict"],
  items: readonly CriticItem[],
  flagged: readonly string[],
): boolean {
  return (
    verdict === "pass" &&
    items.every(
      (item) =>
        criticReadsWhole(item) &&
        flagged.every((body) => bodySimilarity(item.body, body) < PROPOSE_DUPLICATE_SIMILARITY),
    )
  );
}

/**
 * Lints the card's copy (voice, facts and brand), then asks the critic about
 * it unless this run already showed it this exact copy (`memory`, keyed by
 * content). A lint failure names every reason; a critic flag sends the copy
 * back once, and the same copy again goes through, never `sure`. The critic
 * stays advisory for what waits on the owner: one that is unsure, or a run
 * without one, lets the copy through, not `sure`.
 */
export async function reviewPublishCopy(
  deps: { critic?: Critic | null },
  ctx: ProposalReviewContext,
  card: PublishCard,
  memory: CriticMemory,
): Promise<ProposalReview> {
  const linted = lintMarketingCard(card, ctx.voice, ctx.facts, ctx.brand);
  if (!linted.ok) {
    const action = ctx.again === "present" ? "present the card again" : "propose it again";
    return { ok: false, error: `Fix the copy, then ${action}:\n${bullets(linted.reasons)}` };
  }
  if (!deps.critic) return { ok: true, sure: false };
  const items = criticItemsOf(card);
  if (items.length === 0) return { ok: true, sure: false };
  const key = criticKey(items);
  const known = memory.verdicts.get(key);
  if (known !== undefined) {
    return { ok: true, sure: vouched(known, items, memory.flagged) };
  }
  const verdict = await deps.critic.review(
    {
      objective: card.objective,
      items,
      voice: { neverSay: ctx.voice.neverSay, learned: await ctx.learned() },
      ...(ctx.brief ? { brief: ctx.brief } : {}),
    },
    ctx.signal,
  );
  memory.verdicts.set(key, verdict.verdict);
  if (verdict.verdict !== "flag") {
    return { ok: true, sure: vouched(verdict.verdict, items, memory.flagged) };
  }
  memory.flagged.push(...items.map((item) => item.body));
  const verb = ctx.again === "present" ? "present" : "propose";
  return {
    ok: false,
    error: `The critic flagged this copy. Fix what it names and ${verb} again, or ${verb} the same copy again to send it as is:\n${bullets(verdict.reasons)}`,
  };
}
