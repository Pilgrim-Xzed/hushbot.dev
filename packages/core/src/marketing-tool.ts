import type { MarketingCard } from "@hush/contracts";
import { isOwnerPostedChannel, MarketingCardSchema, MarketingVersionSchema } from "@hush/contracts";
import * as z from "zod";
import type { AgentToolDef } from "./agent.js";
import type { DraftLintBrand, DraftLintVoice } from "./draft-lint.js";
import { lintMarketingCard } from "./draft-lint.js";

/**
 * Social and mail Feed cards use connected API delivery or owner handoff.
 * Separate owner-requested computer actions do not use this card delivery path.
 */
export const SOCIAL_BROWSER_REFUSAL =
  'Social and mail Feed cards support "api" with a connected account, or "handoff". This card and receipt workflow does not record separate owner-requested browser actions.';

export const PRESENT_MARKETING_TOOL = "present_marketing";

/** Long enough for two short sentences, short enough to stay an introduction. */
export const MARKETING_INTRO_MAX_LENGTH = 400;

const MarketingInput = z.object({
  intro: z
    .string()
    .trim()
    .min(1)
    .max(MARKETING_INTRO_MAX_LENGTH)
    .describe(
      "One or two short sentences your owner reads just before the card, in your own voice: what you did and what needs their decision. The card holds the details; don't repeat them.",
    ),
  card: MarketingCardSchema,
  version: MarketingVersionSchema.optional().default(1),
});

export function isMarketingToolName(name: string): boolean {
  return name === PRESENT_MARKETING_TOOL;
}

/** Native review is available only where this client and run can accept an owner response. */
export function marketingToolDefs(options: {
  enabled: boolean;
  autopilotSetup?: boolean;
}): AgentToolDef[] {
  if (!options.enabled) return [];
  return [
    {
      name: PRESENT_MARKETING_TOOL,
      description:
        (options.autopilotSetup
          ? "Autopilot setup: after successfully saving the bound Product brief or Campaign page, present its brief or plan card and continue. The server records the saved brief and starts the initial plan’s recurring preparation; neither needs owner review. Other card types still end the reply for owner review. "
          : "") +
        "Show one product brief, campaign plan, draft set, results, publish or fixes card for your owner to review. Read product evidence first, keep assumptions distinct, and use measured results only. Drafts remain unpublished; a publish card's items go out only once the owner authorizes them, by the path each item names. Use a fresh version for revisions. Save durable work to the bound Space before presenting it, and never claim a save without a successful write. Introduce the card in intro, as you would in conversation, rather than presenting it silently. Except for saved brief/plan cards during Autopilot setup, presenting ends the reply; the owner's response arrives as their next message. Never supply an owner response, personal details, credentials, or approval on their behalf.",
      inputSchema: MarketingInput,
      endsTurn: !options.autopilotSetup,
    },
  ];
}

export type NormalizedMarketing =
  | { ok: true; intro: string; card: MarketingCard; version: number }
  | { ok: false; error: string };

/** What the draft lint reads: the Voice page's never-say phrases, the brief's facts and the brand, when loaded. */
export interface MarketingLintContext {
  voice?: DraftLintVoice;
  /** Absent: figures go unchecked; present (even empty): every figure needs a fact. */
  facts?: readonly string[];
  /** The product and site host Reddit copy must disclose working on. */
  brand?: DraftLintBrand;
}

/**
 * Bounded snapshots only; server-owned identity and responses never come from
 * model input. A publish card that sends a social or mail item through the
 * bot's browser is refused; its copy is linted next: the model fixes what the
 * reasons name and presents again.
 */
export function normalizeMarketing(
  input: unknown,
  lint: MarketingLintContext = {},
): NormalizedMarketing {
  if (
    typeof input === "object" &&
    input !== null &&
    ("response" in input ||
      "auto" in input ||
      ("card" in input &&
        typeof input.card === "object" &&
        input.card !== null &&
        ("response" in input.card || "auto" in input.card)))
  )
    return {
      ok: false,
      error: "Only the owner can respond to a marketing card. Present an unanswered card.",
    };
  const parsed = MarketingInput.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues.every((issue) => issue.path[0] === "intro")
        ? `Add an intro: one or two short sentences, at most ${MARKETING_INTRO_MAX_LENGTH} characters, on what you did and what needs your owner's decision.`
        : "Invalid marketing card. Check the card fields and their limits before presenting it.",
    };
  if (parsed.data.card.type === "publish") {
    if (
      parsed.data.card.items.some(
        (item) => item.path === "browser" && isOwnerPostedChannel(item.channel),
      )
    )
      return { ok: false, error: SOCIAL_BROWSER_REFUSAL };
    const checked = lintMarketingCard(
      parsed.data.card,
      lint.voice ?? { neverSay: [] },
      lint.facts,
      lint.brand,
    );
    if (!checked.ok)
      return {
        ok: false,
        error: `Fix the copy, then present the card again:\n${checked.reasons
          .map((reason) => `- ${reason}`)
          .join("\n")}`,
      };
  }
  return {
    ok: true,
    intro: parsed.data.intro,
    card: parsed.data.card,
    version: parsed.data.version,
  };
}
