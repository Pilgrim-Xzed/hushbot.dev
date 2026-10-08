/*
 * The pages offered under `Start with a template`. Each is local markdown in the
 * subset a page preview renders (lib/markdown.tsx): no links, no images and no
 * HTML, so a template never makes the app fetch or open anything. Choosing one
 * creates an ordinary page; nothing here is sent until then.
 */

/** The token a template's icon takes its color from. */
export type PageTemplateTone = "accent" | "success" | "warning" | "danger" | "ink";

export type PageTemplateId = "guide" | "todo" | "tracker" | "weekly" | "meeting" | "reading";

export type PageTemplate = {
  id: PageTemplateId;
  /** The card's label and the new page's title. */
  name: string;
  tone: PageTemplateTone;
  body: string;
};

const GUIDE = `Pages keep what you and your bot want to remember. Your bot can search, read and write them while it works, and you can edit them here.

## Writing

- **Edit** shows the text; **Preview** shows how it reads.
- Changes save on their own.
- The … menu adds a subpage or deletes a page.

## Formatting

- \`#\`, \`##\` and \`###\` start headings.
- \`**bold**\`, \`*italic*\` and \`\` \`code\` \`\`.
- \`-\` starts a list and \`1.\` a numbered one.
- \`- [ ]\` starts a task and \`- [x]\` marks it done.
- \`>\` starts a quote and \`---\` draws a line.

## Try it

- [ ] Rename this page.
- [ ] Ask your bot to keep its notes here.
`;

const TODO = `## Today

- [ ] The first thing
- [ ] The next thing

## Later

- [ ] Something that can wait

## Done

- [x] Start a to-do list
`;

const TRACKER = `## Goal

What done looks like, in one sentence.

## Status

**On track.** Checked today.

## Milestones

- [ ] Plan
- [ ] Build
- [ ] Review
- [ ] Ship

## Open questions

- …

---

> Decisions and anything worth keeping go here.
`;

const WEEKLY = `## Highlights

- …

## Done

- …

## Next week

- …

## Blockers

- None
`;

const MEETING = `**When:** …
**Who:** …

## Agenda

1. …
2. …

## Notes

- …

## Decisions

- …

## Next steps

- [ ] Who does what, by when
`;

const READING = `## Reading now

- [ ] Title, by author

## Up next

- [ ] Title, by author

## Finished

- [x] Title, by author

> A line on why each one is worth it.
`;

export const PAGE_TEMPLATES: readonly PageTemplate[] = [
  { id: "guide", name: "Your guide to pages", tone: "accent", body: GUIDE },
  { id: "todo", name: "To-do list", tone: "success", body: TODO },
  { id: "tracker", name: "Project tracker", tone: "warning", body: TRACKER },
  { id: "weekly", name: "Weekly update", tone: "danger", body: WEEKLY },
  { id: "meeting", name: "Meeting notes", tone: "ink", body: MEETING },
  { id: "reading", name: "Reading list", tone: "accent", body: READING },
];
