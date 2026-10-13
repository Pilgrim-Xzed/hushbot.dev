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
/**
 * The sections the weekly review rewrites at each review, on the pages it
 * finds by role: the stored plan and review are the record, these are its
 * renderings, so an edit to them lasts until the next review.
 */
export const CMO_REVIEW_HEADINGS = {
  /** Results: one "### Week of" entry per week, newest first. */
  results: "## Aggregate results",
  /** Campaign: the plan for the week. */
  thisWeek: "## This week",
  /** Experiments: the current experiment. */
  running: "## Running",
  /** Experiments: finished experiments with their verdicts, newest first. */
  done: "## Done",
} as const;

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

## Goal and plan

Record the outcome, selected channels, rationale, next action and time/cost limits. External spend starts at zero.

${CMO_REVIEW_HEADINGS.thisWeek}

Set by the weekly review.

## Drafts and review

No drafts yet. Keep the draft id, version, exact text and review decision together. Mark affected approvals stale when the goal, brief, channels or content changes.

## Handoff

Nothing authorized, scheduled or published. Record execution permission separately from draft review.
`,
  },
  {
    title: CMO_PAGE_TITLES.results,
    body: `Aggregate results, week by week from the weekly review; never event-level data.

${CMO_REVIEW_HEADINGS.results}

Aggregate totals only, newest week first.

## Interpretation

Separate observations from hypotheses and note missing evidence.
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
      "Reddit and Hacker News: where to take part, the rules there, and when to stay quiet.",
      "## Watchlist",
      "## Rules",
      "## Cooldowns",
    ),
  },
  {
    title: CMO_PAGE_TITLES.social,
    body: skillPage("X and LinkedIn: what to say, in whose voice, and how often."),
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

${CMO_REVIEW_HEADINGS.running}

${CMO_REVIEW_HEADINGS.done}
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
 * Bodies the kit once gave the Product brief, Campaign and Results pages: a
 * page still reading as one of these holds nothing anyone wrote. Append a
 * body here whenever the kit's changes; never remove one.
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
  // Campaign and Results from 41174ec until the weekly review: no "This week", and a "Next experiment".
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
  `Supplied aggregate results and the next experiment; never event-level data.

## Aggregate results

No results supplied. Record the period, source and aggregate totals only.

## Interpretation

Separate observations from hypotheses and note missing evidence.

## Next experiment

Choose one change and a success measure after reviewing the results.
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
] as const satisfies readonly SkillId[];

export const BOT_TEMPLATES: readonly BotTemplate[] = [
  {
    id: "cmo",
    name: "CMO",
    description: "Understand your product, plan campaigns, and shape the work together.",
    offer: "Run my marketing",
    pitch: "Reads your site, plans campaigns, drafts and publishes for your review",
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
