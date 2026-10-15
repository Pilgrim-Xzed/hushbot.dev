import * as z from "zod";
import { cmoBrowserChannels } from "./cmo-slots.js";
import type { StandingGrantRequest } from "./connections.js";
import { STANDING_GRANT_CHANNELS, StandingGrantRequestSchema } from "./connections.js";
import { Id, IsoDate } from "./domain.js";
import {
  DestinationIdSchema,
  HttpsUrlSchema,
  MARKETING_ITEM_BODY_MAX_LENGTH,
  MARKETING_ITEM_CHANNELS,
  MARKETING_ITEM_PATHS,
  MARKETING_ITEM_RULE_MAX_LENGTH,
  MARKETING_ITEM_TITLE_MAX_LENGTH,
} from "./marketing-items.js";
import { TimeZoneSchema } from "./time-zone.js";

export const MARKETING_DRAFT_MAX_LENGTH = 2000;
export const MARKETING_NOTE_MAX_LENGTH = 1000;
/** Drafts per card; a plan may name more channels than one drafts card covers. */
export const MARKETING_CHANNELS_MAX = 3;
export const MARKETING_PLAN_CHANNELS_MAX = 8;
export const MARKETING_PUBLISH_ITEMS_MAX = 5;
export const MARKETING_FIXES_MAX = 8;
/** The widest selection any card allows; each card's own item count bounds it further. */
export const MARKETING_SELECTED_MAX = 8;
export const MARKETING_FACTS_MAX = 6;
export const MARKETING_METRICS_MAX = 6;

const text = (max: number) => z.string().trim().min(1).max(max);
const ItemId = text(64);
export const MarketingVersionSchema = z.number().int().positive().max(1_000_000);

export const MarketingFactSchema = z.object({ claim: text(300), evidence: text(400) });
export const MarketingChannelSchema = z.object({
  id: ItemId,
  label: text(60),
  rationale: text(300),
  deliverable: text(300),
});
export const MarketingDraftSchema = z.object({
  id: ItemId,
  channel: text(60),
  title: text(120),
  body: text(MARKETING_DRAFT_MAX_LENGTH),
  evidence: text(600).optional(),
});
export const MarketingMetricSchema = z.object({
  label: text(80),
  value: text(100),
  baseline: text(100).optional(),
});

/** What a publish card may carry; fixes, PRs and video go through their own cards. */
export const MARKETING_PUBLISH_KINDS = ["post", "article", "comment", "outreach", "reply"] as const;
export const MarketingPublishItemSchema = z.object({
  id: ItemId,
  kind: z.enum(MARKETING_PUBLISH_KINDS),
  channel: z.enum(MARKETING_ITEM_CHANNELS),
  title: text(MARKETING_ITEM_TITLE_MAX_LENGTH),
  body: text(MARKETING_ITEM_BODY_MAX_LENGTH),
  /** The Space page the body came from, at the revision it was read. */
  pageId: Id.optional(),
  revision: z.number().int().min(1).optional(),
  /** The community's rule, shown on the card. */
  rule: text(MARKETING_ITEM_RULE_MAX_LENGTH).optional(),
  path: z.enum(MARKETING_ITEM_PATHS),
  /** A connected destination the model proposes for an "api" item; the owner's pick on the answer wins. */
  destinationId: DestinationIdSchema.optional(),
  scheduledFor: IsoDate.optional(),
  estimateCents: z.number().int().min(0).optional(),
});
export type MarketingPublishItem = z.infer<typeof MarketingPublishItemSchema>;

export const MARKETING_FIX_KINDS = [
  "title",
  "meta",
  "h1",
  "canonical",
  "schema",
  "alt",
  "link",
  "other",
] as const;
export const MARKETING_FIX_PATHS = ["cms", "pr", "manual"] as const;
export const MarketingFixSchema = z.object({
  id: ItemId,
  /** A page on the owner's own site. */
  url: HttpsUrlSchema,
  kind: z.enum(MARKETING_FIX_KINDS),
  before: text(1000),
  after: text(1000),
  why: text(300),
  path: z.enum(MARKETING_FIX_PATHS),
});
export type MarketingFix = z.infer<typeof MarketingFixSchema>;

const uniqueIds = (items: readonly { id: string }[]) =>
  new Set(items.map((item) => item.id)).size === items.length;

export const MarketingBriefSchema = z.object({
  type: z.literal("brief"),
  product: text(120),
  audience: text(400),
  promise: text(400),
  facts: z.array(MarketingFactSchema).max(MARKETING_FACTS_MAX),
  voice: text(240),
  constraints: z.array(text(200)).max(6),
  assumptions: z.array(text(200)).max(6),
});
export const MarketingPlanSchema = z.object({
  type: z.literal("plan"),
  objective: text(300),
  channels: z
    .array(MarketingChannelSchema)
    .min(1)
    .max(MARKETING_PLAN_CHANNELS_MAX)
    .refine(uniqueIds, "Channel ids must be unique"),
  metric: text(300),
  budget: text(300),
});
export const MarketingDraftsSchema = z.object({
  type: z.literal("drafts"),
  objective: text(300),
  drafts: z
    .array(MarketingDraftSchema)
    .min(1)
    .max(MARKETING_CHANNELS_MAX)
    .refine(uniqueIds, "Draft ids must be unique"),
});
export const MarketingResultsSchema = z.object({
  type: z.literal("results"),
  period: text(120),
  source: text(400),
  metrics: z.array(MarketingMetricSchema).min(1).max(MARKETING_METRICS_MAX),
  learning: text(600),
  nextExperiment: text(600),
});
/** Copy ready to go out; authorizing creates one ledger item per selected entry. */
export const MarketingPublishSchema = z.object({
  type: z.literal("publish"),
  objective: text(300),
  items: z
    .array(MarketingPublishItemSchema)
    .min(1)
    .max(MARKETING_PUBLISH_ITEMS_MAX)
    .refine(uniqueIds, "Item ids must be unique"),
});
/** Site changes with before/after; applying creates one ledger item per selected fix. */
export const MarketingFixesSchema = z.object({
  type: z.literal("fixes"),
  objective: text(300),
  fixes: z
    .array(MarketingFixSchema)
    .min(1)
    .max(MARKETING_FIXES_MAX)
    .refine(uniqueIds, "Fix ids must be unique"),
});

/** Plain, bounded content only. Evidence is text, never executable markup or a provider request. */
export const MarketingCardSchema = z.discriminatedUnion("type", [
  MarketingBriefSchema,
  MarketingPlanSchema,
  MarketingDraftsSchema,
  MarketingResultsSchema,
  MarketingPublishSchema,
  MarketingFixesSchema,
]);
export type MarketingCard = z.infer<typeof MarketingCardSchema>;
export type MarketingDraft = z.infer<typeof MarketingDraftSchema>;

export const MARKETING_ACTIONS = [
  "confirm",
  "revise",
  "approve",
  "experiment",
  "authorize",
  "apply",
] as const;
export const MarketingActionSchema = z.enum(MARKETING_ACTIONS);
export type MarketingAction = z.infer<typeof MarketingActionSchema>;
/** Bounded by the widest editable body; drafts are held to their own shorter cap. */
export const MarketingEditSchema = z.object({
  id: ItemId,
  body: text(MARKETING_ITEM_BODY_MAX_LENGTH),
});
/** The owner's destination for one publish item; null sends it by hand. */
export const MarketingDestinationPickSchema = z.object({
  id: ItemId,
  destinationId: DestinationIdSchema.nullable(),
});
export type MarketingDestinationPick = z.infer<typeof MarketingDestinationPickSchema>;

const DecisionShape = {
  version: MarketingVersionSchema,
  action: MarketingActionSchema,
  /** A confirmed plan's cadence. Absent only on decisions made by older clients. */
  workMode: z.enum(["once", "recurring"]).optional(),
  /** Owner-selected authority; never a model-authored plan field. */
  executionMode: z.enum(["review", "publish_and_reply"]).optional(),
  selectedIds: z
    .array(ItemId)
    .min(1)
    .max(MARKETING_SELECTED_MAX)
    .refine((ids) => new Set(ids).size === ids.length, "Selected ids must be unique")
    .optional(),
  edits: z
    .array(MarketingEditSchema)
    .min(1)
    .max(MARKETING_PUBLISH_ITEMS_MAX)
    .refine(uniqueIds, "Edited ids must be unique")
    .optional(),
  /** Per selected publish item; only with "authorize". */
  destinations: z
    .array(MarketingDestinationPickSchema)
    .min(1)
    .max(MARKETING_PUBLISH_ITEMS_MAX)
    .refine(uniqueIds, "Picked ids must be unique")
    .optional(),
  /** Lets scheduled runs keep publishing at one picked cms or repo destination; only with "authorize". */
  standingGrant: StandingGrantRequestSchema.optional(),
  note: text(MARKETING_NOTE_MAX_LENGTH).optional(),
};

/**
 * An owner's proposed decision. The server matches it against one unanswered
 * immutable block. `timeZone` places the slot schedules a confirmed plan
 * creates; it is never kept on the response.
 */
export const MarketingAnswerSchema = z.object({
  blockId: ItemId,
  ...DecisionShape,
  timeZone: TimeZoneSchema.optional(),
});
export type MarketingAnswer = z.infer<typeof MarketingAnswerSchema>;

/**
 * Server-created review record. The snapshot holds the selected items and exact
 * submitted bodies; a later card never inherits this decision. "authorize"
 * and "apply" allow the paths shown; a recurring plan's explicit owner
 * executionMode separately authorizes browser publishing on selected channels.
 */
export const MarketingResponseSchema = z.object({
  ...DecisionShape,
  snapshot: MarketingCardSchema,
});
export type MarketingResponse = z.infer<typeof MarketingResponseSchema>;

/** Server-owned receipt on the durable owner message; allows interrupted review writes to heal. */
export const MarketingReceiptSchema = z.object({
  blockId: ItemId,
  response: MarketingResponseSchema,
});
export type MarketingReceipt = z.infer<typeof MarketingReceiptSchema>;

export const MarketingBlockSchema = z
  .object({
    kind: z.literal("marketing"),
    id: ItemId,
    version: MarketingVersionSchema,
    card: MarketingCardSchema,
    response: MarketingResponseSchema.optional(),
    /** Server receipt for setup the owner delegated at creation, never an owner approval. */
    auto: z
      .object({
        by: z.literal("autopilot"),
        at: IsoDate,
        page: z.object({ spaceId: Id, pageId: Id, revision: z.number().int().positive() }),
        workMode: z.literal("recurring").optional(),
      })
      .optional(),
  })
  .refine(
    (block) =>
      !block.auto ||
      (!block.response &&
        (block.card.type === "brief" || block.card.type === "plan") &&
        (block.card.type === "plan" ? block.auto.workMode === "recurring" : !block.auto.workMode)),
    { message: "Only saved setup briefs and recurring plans can have an autopilot receipt." },
  );
export type MarketingBlock = z.infer<typeof MarketingBlockSchema>;

/** The primary action for the content shown, followed by a request for changes. */
export function marketingActions(card: MarketingCard): readonly MarketingAction[] {
  switch (card.type) {
    case "brief":
    case "plan":
      return ["confirm", "revise"];
    case "drafts":
      return ["approve", "revise"];
    case "results":
      return ["experiment", "revise"];
    case "publish":
      return ["authorize", "revise"];
    case "fixes":
      return ["apply", "revise"];
  }
}

/** The selectable entries of a card, or null for a card that is taken whole. */
function cardItems(card: MarketingCard): readonly { id: string }[] | null {
  switch (card.type) {
    case "plan":
      return card.channels;
    case "drafts":
      return card.drafts;
    case "publish":
      return card.items;
    case "fixes":
      return card.fixes;
    case "brief":
    case "results":
      return null;
  }
}

/** The longest body an edit may submit for this card; 0 when its entries cannot be edited. */
function editableLength(card: MarketingCard): number {
  switch (card.type) {
    case "drafts":
      return MARKETING_DRAFT_MAX_LENGTH;
    case "publish":
      return MARKETING_ITEM_BODY_MAX_LENGTH;
    default:
      return 0;
  }
}

/** The owner's pick wins over the card's: a destination makes the path "api", null makes it handoff. */
function place(
  item: MarketingPublishItem,
  picks: readonly MarketingDestinationPick[] | undefined,
): MarketingPublishItem {
  const pick = picks?.find((entry) => entry.id === item.id);
  if (!pick) return item;
  const { destinationId: _proposed, ...rest } = item;
  return pick.destinationId
    ? { ...rest, destinationId: pick.destinationId, path: "api" }
    : { ...rest, path: "handoff" };
}

/**
 * Validate an owner's action against the card actually shown. Clones all data,
 * applies only allowed edits, and orders picks by the card, never by client order.
 * Chat ownership, latest-message checks and durable idempotency belong to core.
 */
export function validateMarketingAnswer(
  block: MarketingBlock,
  input: unknown,
): MarketingResponse | null {
  const parsed = MarketingAnswerSchema.safeParse(input);
  if (!parsed.success || block.response || block.auto) return null;
  const answer = parsed.data;
  if (answer.blockId !== block.id || answer.version !== block.version) return null;
  if (!marketingActions(block.card).includes(answer.action)) return null;
  const parsedCard = MarketingCardSchema.safeParse(block.card);
  if (!parsedCard.success) return null;
  const card = parsedCard.data;
  if (answer.workMode && (card.type !== "plan" || answer.action !== "confirm")) return null;
  if (
    answer.executionMode &&
    (card.type !== "plan" || answer.action !== "confirm" || answer.workMode !== "recurring")
  )
    return null;
  if (
    answer.executionMode === "publish_and_reply" &&
    card.type === "plan" &&
    cmoBrowserChannels(card.channels.filter((channel) => answer.selectedIds?.includes(channel.id)))
      .length === 0
  )
    return null;
  const selected = answer.selectedIds;
  const edits = answer.edits;
  if (answer.action === "revise" && !answer.note && !edits?.length) return null;
  const editable = editableLength(card);
  if (edits && (editable === 0 || edits.some((edit) => edit.body.length > editable))) return null;
  const picks = answer.destinations;
  const grant = answer.standingGrant;
  // Destinations and standing grants are part of an authorization, nothing else.
  if ((picks || grant) && answer.action !== "authorize") return null;

  let selectedIds: string[] | undefined;
  const items = cardItems(card);
  if (items) {
    const offered = new Set(items.map((item) => item.id));
    if (selected?.some((id) => !offered.has(id))) return null;
    if (answer.action !== "revise" && !selected?.length) return null;
    const unselected = (id: string) => !offered.has(id) || (selected && !selected.includes(id));
    if (edits?.some((edit) => unselected(edit.id)) || picks?.some((pick) => unselected(pick.id))) {
      return null;
    }
    selectedIds = selected
      ? items.filter((item) => selected.includes(item.id)).map((item) => item.id)
      : undefined;
    const keep = (id: string) => !selectedIds || selectedIds.includes(id);
    const body = (id: string, original: string) =>
      edits?.find((edit) => edit.id === id)?.body ?? original;
    switch (card.type) {
      case "plan":
        card.channels = card.channels.filter((channel) => keep(channel.id));
        break;
      case "drafts":
        card.drafts = card.drafts
          .filter((draft) => keep(draft.id))
          .map((draft) => ({ ...draft, body: body(draft.id, draft.body) }));
        break;
      case "publish":
        card.items = card.items
          .filter((item) => keep(item.id))
          .map((item) => place({ ...item, body: body(item.id, item.body) }, picks));
        break;
      case "fixes":
        card.fixes = card.fixes.filter((fix) => keep(fix.id));
        break;
      default:
        break;
    }
  } else if (selected) {
    return null;
  }
  // A grant covers only a destination a selected item of the scope's channel goes to now.
  if (grant) {
    if (card.type !== "publish") return null;
    const channel = STANDING_GRANT_CHANNELS[grant.scope];
    const covered = card.items.some(
      (item) => item.destinationId === grant.destinationId && item.channel === channel,
    );
    if (!covered) return null;
  }

  return MarketingResponseSchema.parse({
    version: block.version,
    action: answer.action,
    ...(answer.workMode ? { workMode: answer.workMode } : {}),
    ...(answer.executionMode ? { executionMode: answer.executionMode } : {}),
    ...(selectedIds ? { selectedIds } : {}),
    ...(edits ? { edits } : {}),
    ...(picks ? { destinations: picks } : {}),
    ...(grant ? { standingGrant: grant } : {}),
    ...(answer.note ? { note: answer.note } : {}),
    snapshot: card,
  });
}

function cardText(card: MarketingCard): string {
  switch (card.type) {
    case "brief":
      return [
        `Product: ${card.product}`,
        `Audience: ${card.audience}`,
        `Promise: ${card.promise}`,
        ...card.facts.map((fact) => `Claim: ${fact.claim}\nEvidence: ${fact.evidence}`),
        `Voice: ${card.voice}`,
        ...card.constraints.map((constraint) => `Constraint: ${constraint}`),
        ...card.assumptions.map((assumption) => `Assumption: ${assumption}`),
      ].join("\n");
    case "plan":
      return [
        `Objective: ${card.objective}`,
        ...card.channels.map(
          (channel) =>
            `${channel.label} [${channel.id}]: ${channel.deliverable}\nWhy: ${channel.rationale}`,
        ),
        `Success measure: ${card.metric}`,
        `Budget: ${card.budget}`,
      ].join("\n");
    case "drafts":
      return [
        `Objective: ${card.objective}`,
        ...card.drafts.map((draft) =>
          [
            `${draft.channel} / ${draft.title} [${draft.id}]`,
            draft.body,
            ...(draft.evidence ? [`Evidence: ${draft.evidence}`] : []),
          ].join("\n\n"),
        ),
      ].join("\n\n");
    case "results":
      return [
        `Period: ${card.period}`,
        `Source: ${card.source}`,
        ...card.metrics.map(
          (metric) =>
            `${metric.label}: ${metric.value}${metric.baseline ? ` (baseline: ${metric.baseline})` : ""}`,
        ),
        `Learning: ${card.learning}`,
        `Next experiment: ${card.nextExperiment}`,
      ].join("\n");
    case "publish":
      return [
        `Objective: ${card.objective}`,
        ...card.items.map((item) =>
          [
            `${item.channel} / ${item.title} [${item.id}] · ${item.kind} · ${item.path}${
              item.scheduledFor ? ` · ${item.scheduledFor}` : ""
            }`,
            item.body,
            ...(item.rule ? [`Rule: ${item.rule}`] : []),
          ].join("\n\n"),
        ),
      ].join("\n\n");
    case "fixes":
      return [
        `Objective: ${card.objective}`,
        ...card.fixes.map((fix) =>
          [
            `${fix.kind} on ${fix.url} [${fix.id}] · ${fix.path}`,
            `Before: ${fix.before}`,
            `After: ${fix.after}`,
            `Why: ${fix.why}`,
          ].join("\n"),
        ),
      ].join("\n\n");
  }
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function responseLabel(response: MarketingResponse): string {
  const { snapshot } = response;
  switch (response.action) {
    case "confirm":
      return snapshot.type === "brief" ? "Confirmed product brief" : "Confirmed campaign plan";
    case "revise":
      return "Requested changes";
    case "approve":
      return "Approved exact draft content";
    case "experiment":
      return "Selected next experiment";
    case "authorize":
      return `Authorized ${plural(snapshot.type === "publish" ? snapshot.items.length : 0, "item")}`;
    case "apply":
      return `Applied ${plural(snapshot.type === "fixes" ? snapshot.fixes.length : 0, "fix", "fixes")}`;
  }
}

/** What the decision does and does not let happen; part of the durable owner message. */
function responseFooter(response: MarketingResponse): string {
  switch (response.action) {
    case "authorize":
      return "Authorized by the paths shown. Nothing counts as published until a receipt confirms it; this does not authorize spending.";
    case "apply":
      return "Fixes go out by the paths shown. Nothing counts as changed until a receipt confirms it.";
    case "confirm":
      return response.snapshot.type === "plan"
        ? response.workMode === "once"
          ? "Use this plan once. Existing recurring work stays unchanged. This does not authorize sending, publishing or spending."
          : response.executionMode === "publish_and_reply"
            ? "Run this campaign on the selected social channels: publish and reply through the signed-in browser without per-action approval. Growth and Follow-up run daily. No paid spend or unsolicited bulk messages. Existing Feed approvals and limits still apply."
            : "Confirming a plan sets the bot's daily slots. It does not authorize sending, publishing or spending."
        : "This decision does not authorize sending, publishing, scheduling or spending.";
    default:
      return "This decision does not authorize sending, publishing, scheduling or spending.";
  }
}

function grantText(grant: StandingGrantRequest): string {
  const what = grant.scope === "cms_drafts" ? "drafts" : "pull requests";
  return `Standing grant: ${what} at the chosen destination for ${plural(grant.days, "day")}, up to ${plural(grant.cap, "item")} a day.`;
}

function responseText(response: MarketingResponse): string {
  return [
    `${responseLabel(response)} · v${response.version}`,
    cardText(response.snapshot),
    ...(response.note ? [`Owner note: ${response.note}`] : []),
    ...(response.standingGrant ? [grantText(response.standingGrant)] : []),
    responseFooter(response),
  ].join("\n\n");
}

/** Canonical owner message, including the exact selected/edited content; empty for an invalid action. */
export function marketingAnswerText(block: MarketingBlock, answer: MarketingAnswer): string {
  const response = validateMarketingAnswer(block, answer);
  return response ? responseText(response) : "";
}

/** Plain-text history, copy and voice fallback; never renders content as HTML. */
export function marketingText(block: MarketingBlock): string {
  if (block.response) return responseText(block.response);
  return [`${marketingSummary(block)} · v${block.version}`, cardText(block.card)].join("\n\n");
}

/** A concise conversation-list summary, with no claim that an external action occurred. */
export function marketingSummary(block: MarketingBlock): string {
  if (block.response) return responseLabel(block.response);
  if (block.auto)
    return block.card.type === "plan" ? "Marketing plan saved" : "Product brief saved";
  switch (block.card.type) {
    case "brief":
      return "Product brief to review";
    case "plan":
      return "Campaign plan to review";
    case "drafts":
      return `${plural(block.card.drafts.length, "draft")} to review`;
    case "results":
      return "Results and next experiment";
    case "publish":
      return `${plural(block.card.items.length, "item")} to authorize`;
    case "fixes":
      return `${plural(block.card.fixes.length, "fix", "fixes")} to apply`;
  }
}
