import type { CmoRole } from "./cmo-space.js";
import type { SkillId, StarterPage } from "./skills-catalog.js";

/** First-party bot presets. Pure data: choosing a template makes no external requests. */
export const BOT_TEMPLATE_IDS = ["cmo"] as const;
export type BotTemplateId = (typeof BOT_TEMPLATE_IDS)[number];

export type BotTemplate = {
  id: BotTemplateId;
  name: string;
  description: string;
  /** The type question's row for this template: what the owner asks for, and what it does. */
  offer: string;
  pitch: string;
  defaultName: string;
  /** Enabled on the bot at setup, without starter kits: the template owns the Space below. */
  skillIds: readonly SkillId[];
  /** The template Space's pages, in order. Each body opens with its purpose, then stable H2s. */
  pages: readonly StarterPage[];
};

/**
 * The CMO Space's fixed page titles, by role. Code finds the pages by role
 * (their ids); these are the titles the structure keeps them at.
 */
export const CMO_PAGE_TITLES = {
  brief: "Product brief",
  campaign: "Campaign",
  results: "Results",
  voice: "Voice",
  site: "Site snapshot",
  search: "Search",
  geo: "AI visibility",
  communities: "Communities",
  social: "Social",
  fixes: "Fixes",
  media: "Media",
  creators: "Creators",
  competitors: "Competitors",
  experiments: "Experiments",
} as const satisfies Record<CmoRole, string>;

/** The H2 every skill page carries; a run that finds it empty ends early. */
export const CMO_CHANGED_HEADING = "## Changed since last run";
export const CMO_PROPOSALS_HEADING = "## Proposals";

const skillPage = (purpose: string, ...extra: string[]): string =>
  [purpose, CMO_CHANGED_HEADING, "## Instructions", ...extra, CMO_PROPOSALS_HEADING].join("\n\n") +
  "\n";

/** The template Space's fixed pages, one per role in `CMO_ROLES` order (the index is the id slot). */
const CMO_PAGES: readonly StarterPage[] = [
  {
    title: CMO_PAGE_TITLES.brief,
    body: `One source for this bot’s product facts: what it is, who it is for and what can be claimed.

## Summary

Not set. One paragraph: the product, who it is for, the promise and the site URL.

## Product and audience

Not set.

## Problem and promise

Not set.

## Supported claims and sources

Record each claim, its supporting source, source date and when checked.

## Voice and constraints

Not set.

## Assumptions and decisions

Keep assumptions separate from confirmed facts.
`,
  },
  {
    title: CMO_PAGE_TITLES.campaign,
    body: `The current campaign: its goal, the plan, drafts under review and what was handed off.

## Checkpoint

Not started.

## Next

Threads, comments and conversations to revisit, with links and dates.

## Blocked

Platforms signed out or behind a human check, with the date; cleared when the owner signs in again.

## Goal and plan

Record the outcome, selected channels, rationale, next action and time/cost limits. External spend starts at zero.

## Drafts and review

No drafts yet. Keep the draft id, version, exact text and review decision together. Mark affected approvals stale when the goal, brief, channels or content changes.

## Handoff

Nothing authorized, scheduled or published. Record execution permission separately from draft review.
`,
  },
  {
    title: CMO_PAGE_TITLES.results,
    body: `Supplied aggregate results and the next experiment; never event-level data.

## Aggregate results

No results supplied. Record the period, source and aggregate totals only.

## Interpretation

Separate observations from hypotheses and note missing evidence.

## Next experiment

Choose one change and a success measure after reviewing the results.
`,
  },
  {
    title: CMO_PAGE_TITLES.voice,
    body: `How the owner sounds, learned from their edits. Read it before writing anything.

## Learned from your edits

## Never say
`,
  },
  {
    title: CMO_PAGE_TITLES.site,
    body: `What the site looks like to a crawler, refreshed by the Measure slot; the bot writes it, nobody edits it by hand.

## Changed since last run

## Pages
`,
  },
  {
    title: CMO_PAGE_TITLES.search,
    body: skillPage(
      "Search work: what the site should rank for and what to fix, from the Site snapshot.",
    ),
  },
  {
    title: CMO_PAGE_TITLES.geo,
    body: skillPage(
      "Structural readiness for AI answers: llms.txt, FAQ schema, answerable headings. Readiness, never a score.",
      "## Readiness",
    ),
  },
  {
    title: CMO_PAGE_TITLES.communities,
    body: skillPage(
      "Reddit, Discord and other approved communities: useful conversations, local rules, support and follow-up. Hacker News preparation follows its own skill.",
      "## Watchlist",
      "## Rules",
      "## Cooldowns",
      "## Discord\n\nThe server link, the channels the bot may post in, the announcements and welcome channels, and the moderation scope; none until the owner writes it.",
    ),
  },
  {
    title: CMO_PAGE_TITLES.social,
    body: skillPage(
      "Social channels: native posts, product demonstrations, comments and follow-up across the owner's approved platforms.",
      "## Channels",
      "## Next actions",
      "## Learned\n\nWhat got replies and what did not, dated.",
    ),
  },
  {
    title: CMO_PAGE_TITLES.fixes,
    body: skillPage(
      "Site fixes proposed, applied or waiting; never claimed merged without a receipt.",
    ),
  },
  {
    title: CMO_PAGE_TITLES.media,
    body: skillPage("Long-form work: articles and video briefs live under this page."),
  },
  {
    title: CMO_PAGE_TITLES.creators,
    body: skillPage(
      "Creators worth working with and how to reach them; outreach needs a sender and an opt-out line.",
      "## Sender",
      "## Do not contact",
      "## Shortlist",
    ),
  },
  {
    title: CMO_PAGE_TITLES.competitors,
    body: `Who else solves this problem, from public sources only; differences, never disparagement.

## Changed since last run

## Competitors

## Notes
`,
  },
  {
    title: CMO_PAGE_TITLES.experiments,
    body: `One change at a time: the bet, how it is measured, and what happened.

## Running

## Done
`,
  },
];

/** Each CMO page's role, parallel to the template's pages. Append only, never reorder. */
export const CMO_PAGE_ROLES: readonly CmoRole[] = [
  "brief",
  "campaign",
  "results",
  "voice",
  "site",
  "search",
  "geo",
  "communities",
  "social",
  "fixes",
  "media",
  "creators",
  "competitors",
  "experiments",
];

/**
 * Bodies the kit once gave its pages: a page still reading as one of these
 * holds nothing anyone wrote (core compares the Product brief, Campaign and
 * Results pages). Append a body here whenever the kit's changes; never
 * remove or reorder one, since tests and core address them by index.
 */
export const CMO_PRIOR_KIT_BODIES: readonly string[] = [
  // The first kit's three pages (330d55f).
  `One source for this bot’s product facts. Fill it from your answers and supporting evidence.

## Product and audience

Not set.

## Problem and promise

Not set.

## Supported claims and sources

Record each claim, its supporting source, source date and when checked.

## Voice and constraints

Not set.

## Assumptions and decisions

Keep assumptions separate from confirmed facts.
`,
  `## Checkpoint

Not started.

## Goal and plan

Record the outcome, selected channels, rationale, next action and time/cost limits. External spend starts at zero.

## Drafts and review

No drafts yet. Keep the draft id, version, exact text and review decision together. Mark affected approvals stale when the goal, brief, channels or content changes.

## Handoff

Nothing authorized, scheduled or published. Record execution permission separately from draft review.
`,
  `## Aggregate results

No results supplied. Record the period, source and aggregate totals only.

## Interpretation

Separate observations from hypotheses and note missing evidence.

## Next experiment

Choose one change and a success measure after reviewing the results.
`,
  // The kit before the browser slots' ## Next, ## Blocked, ## Discord and ## Learned: Campaign, Communities, Social.
  `The current campaign: its goal, the plan, drafts under review and what was handed off.

## Checkpoint

Not started.

## Goal and plan

Record the outcome, selected channels, rationale, next action and time/cost limits. External spend starts at zero.

## Drafts and review

No drafts yet. Keep the draft id, version, exact text and review decision together. Mark affected approvals stale when the goal, brief, channels or content changes.

## Handoff

Nothing authorized, scheduled or published. Record execution permission separately from draft review.
`,
  `Reddit, Discord and other approved communities: useful conversations, local rules, support and follow-up. Hacker News preparation follows its own skill.

## Changed since last run

## Instructions

## Watchlist

## Rules

## Cooldowns

## Proposals
`,
  `Social channels: native posts, product demonstrations, comments and follow-up across the owner's approved platforms.

## Changed since last run

## Instructions

## Channels

## Next actions

## Proposals
`,
];

/** The channel skills a confirmed plan can enable; product_marketing conducts them. */
export const CMO_CHANNEL_SKILL_IDS = [
  "seo",
  "geo",
  "reddit",
  "hacker_news",
  "x",
  "linkedin",
  "articles",
  "site_fixes",
  "ugc_video",
  "influencer",
  "social_growth",
] as const satisfies readonly SkillId[];

export const BOT_TEMPLATES: readonly BotTemplate[] = [
  {
    id: "cmo",
    name: "CMO",
    description: "Research your market, run campaigns, and build your community.",
    offer: "Run my marketing",
    pitch: "Plans campaigns, publishes, and follows up with your community",
    defaultName: "CMO",
    skillIds: ["product_marketing", ...CMO_CHANNEL_SKILL_IDS],
    pages: CMO_PAGES,
  },
];

export function findBotTemplate(id: string): BotTemplate | null {
  return BOT_TEMPLATES.find((template) => template.id === id) ?? null;
}

/** What a new bot is asked before it exists; its rows are `botTypeOptions`. */
export const BOT_TYPE_QUESTION = "What kind of bot?";

/** The type question's last row: a bot without a template. */
export const BLANK_BOT_OPTION = {
  label: "Help with anything",
  description: "Research, documents, inbox and calendar",
} as const;

/** A question holds four rows, and the blank bot keeps one. */
const BOT_TYPE_TEMPLATES_MAX = 3;

/**
 * The type question's rows: one per template, in `BOT_TEMPLATES` order, then
 * the blank bot. A pick at index `i` below `BOT_TEMPLATES.length` is that
 * template; the last row is no template. Fresh objects each time, so a card
 * that edits its rows never changes the template data.
 */
export function botTypeOptions(): { label: string; description: string }[] {
  return [
    ...BOT_TEMPLATES.slice(0, BOT_TYPE_TEMPLATES_MAX).map((template) => ({
      label: template.offer,
      description: template.pitch,
    })),
    { ...BLANK_BOT_OPTION },
  ];
}
