import type { Skill, SkillUse } from "@hush/contracts/skills";
import { SKILL_USES, SKILLS } from "@hush/contracts/skills";
import type { BotTemplate, BotTemplateId } from "@hush/contracts/templates";
import { BLANK_BOT_OPTION, BOT_TEMPLATES, CMO_PAGE_TITLES } from "@hush/contracts/templates";
import { CMO_SECTIONS } from "../../../packages/contracts/src/cmo-space.ts";
import { markdownToHtml } from "../../../packages/contracts/src/markdown.ts";
import { escapeHtml } from "./plans.ts";

/**
 * The skills and bot templates pages, rendered at build time from the app's own catalogs
 * (`@hush/contracts/skills`, `@hush/contracts/templates`), so the site never describes a
 * skill or template differently from the app. Imported only by vite.config.ts and tests,
 * never by a module that ships to the browser.
 */

/** The type question's last row: a bot without a template. */
export type BlankOption = { label: string; description: string };

/**
 * What a skill works with: each use's chip as the app words it (SkillsView's USE_NAMES),
 * its glyph in partials/icons.html, and the few words the key under the skills hero
 * gives it.
 */
export const SKILL_USE_CHIPS: Record<SkillUse, { label: string; icon: string; meaning: string }> = {
  computer: { label: "Computer", icon: "i-computer", meaning: "Uses a cloud computer" },
  spaces: { label: "Spaces", icon: "i-layers", meaning: "Keeps its work in pages" },
  schedule: { label: "Schedule", icon: "i-clock", meaning: "Runs at set times" },
  asks_you: { label: "Asks you", icon: "i-ask", meaning: "Checks with you first" },
};

const MASCOT = '<img src="/assets/hush.png" width="254" height="280" alt="" loading="lazy" />';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const index = (n: number) => String(n).padStart(2, "0");

function useChipHtml(use: SkillUse): string {
  const { label, icon } = SKILL_USE_CHIPS[use];
  return `<svg class="icon" aria-hidden="true"><use href="#${icon}"/></svg>${escapeHtml(label)}`;
}

/**
 * The `##` sections the catalog's own pages carry (a template's Space, a starter kit's),
 * longest first. Playbooks point to them inline ("Read Product brief (## Summary)").
 */
const SECTION_NAMES = [
  ...new Set(
    [
      ...BOT_TEMPLATES.flatMap((template) => template.pages),
      ...SKILLS.flatMap((skill) => skill.starter.space?.pages ?? []),
    ].flatMap((page) => [...page.body.matchAll(/^## (.+)$/gm)].map((match) => match[1] ?? "")),
  ),
]
  .filter((name) => /^[\w ]+$/.test(name))
  .sort((a, b) => b.length - a.length);

/** A playbook's inline "## Summary", which reads as markdown left unrendered on a page. */
const SECTION_REFERENCE = new RegExp(`(?<!<code>)## (?:${SECTION_NAMES.join("|")})\\b`, "g");

/**
 * A playbook under its skill's h3: the title the card already shows dropped, as the app
 * does, its headings demoted below the card's, and its references to a page's sections
 * set as code. Text never yields a raw tag here: `markdownToHtml` escapes every `<`.
 */
export function playbookHtml(skill: Skill): string {
  return markdownToHtml(skill.playbook, { dropTitle: skill.name })
    .replace(
      /<(\/?)h([1-3])>/g,
      (_, close: string, level: string) => `<${close}h${level === "3" ? 5 : 4}>`,
    )
    .replace(SECTION_REFERENCE, (reference) => `<code>${reference}</code>`);
}

/** A starter kit in one line ("1 task · Briefings space"), or null without one. */
export function starterKitLine(skill: Skill): string | null {
  const { tasks, space } = skill.starter;
  const parts = [
    ...(tasks.length > 0 ? [plural(tasks.length, "task")] : []),
    ...(space ? [`${space.name} space`] : []),
  ];
  return parts.length > 0 ? parts.join(" · ") : null;
}

function skillCardHtml(skill: Skill): string {
  const id = escapeHtml(skill.id);
  const kit = starterKitLine(skill);
  const uses = skill.uses.map((use) => `<li class="soft-pill">${useChipHtml(use)}</li>`).join("");
  return `<li class="skill-card" id="${id}">
  <h3><a href="#${id}">${escapeHtml(skill.name)}<span class="skill-hash" aria-hidden="true">#</span></a></h3>
  <p>${escapeHtml(skill.description)}</p>
  <ul class="skill-uses" aria-label="Works with">${uses}</ul>${
    kit ? `\n  <p class="skill-kit"><span>Starter kit</span> ${escapeHtml(kit)}</p>` : ""
  }
  <details class="skill-playbook" id="${id}-playbook">
    <summary>Read the playbook<span aria-hidden="true">+</span></summary>
    <div class="prose">${playbookHtml(skill)}</div>
  </details>
</li>`;
}

type SkillGroup = {
  id: string;
  label: string;
  title: string;
  note: string;
  link: { href: string; text: string } | null;
  skills: readonly Skill[];
};

/**
 * The skills page's groups: the everyday library first (titled with the blank bot's row),
 * then one per template with the skills it turns on (titled with its offer). Catalog order
 * within each; a skill in two templates shows under the first. Empty groups are left out.
 */
export function skillGroups(
  skills: readonly Skill[] = SKILLS,
  templates: readonly BotTemplate[] = BOT_TEMPLATES,
  blank: BlankOption = BLANK_BOT_OPTION,
): SkillGroup[] {
  const placed = new Set<string>();
  const byTemplate = templates.map((template) => {
    const members = skills.filter(
      (skill) => template.skillIds.includes(skill.id) && !placed.has(skill.id),
    );
    for (const skill of members) placed.add(skill.id);
    return { template, members };
  });
  return [
    {
      id: "skills",
      label: "EVERYDAY",
      title: `${blank.label}.`,
      note: "Add any of them to any bot.",
      link: null,
      skills: skills.filter((skill) => !placed.has(skill.id)),
    },
    ...byTemplate.map(({ template, members }) => ({
      id: `${template.id}-skills`,
      label: `${template.name.toUpperCase()} TEMPLATE`,
      title: `${template.offer}.`,
      note: `The ${template.name} template turns these on.`,
      link: { href: `/templates.html#${template.id}`, text: "See the template" },
      skills: members,
    })),
  ].filter((group) => group.skills.length > 0);
}

/**
 * The skills page's content, between the hero and the invitation: a key to the use chips,
 * then a section per group, each a grid of cards. A card's id is its skill's, and its
 * playbook's is `<id>-playbook`, so /skills.html#seo-playbook opens it.
 */
export function skillListHtml(
  skills: readonly Skill[] = SKILLS,
  templates: readonly BotTemplate[] = BOT_TEMPLATES,
  blank: BlankOption = BLANK_BOT_OPTION,
): string {
  const key = SKILL_USES.map(
    (use) =>
      `<div><dt class="soft-pill">${useChipHtml(use)}</dt><dd>${escapeHtml(SKILL_USE_CHIPS[use].meaning)}</dd></div>`,
  ).join("");
  const sections = skillGroups(skills, templates, blank).map((group) => {
    const titleId = `${escapeHtml(group.id)}-heading`;
    const link = group.link
      ? `\n      <a class="text-link" href="${escapeHtml(group.link.href)}">${escapeHtml(group.link.text)} <span aria-hidden="true">↗</span></a>`
      : "";
    return `<section class="skills-section" id="${escapeHtml(group.id)}" aria-labelledby="${titleId}">
  <div class="wrap">
    <div class="section-heading">
      <span class="section-label">${escapeHtml(group.label)}</span>
      <h2 id="${titleId}">${escapeHtml(group.title)}</h2>
      <p>${escapeHtml(group.note)}</p>${link}
    </div>
    <ul class="skill-grid">
${group.skills.map(skillCardHtml).join("\n")}
    </ul>
  </div>
</section>`;
  });
  return [
    `<section class="skill-key-section" aria-label="What the labels mean">
  <div class="wrap"><dl class="skill-key">${key}</dl></div>
</section>`,
    ...sections,
  ].join("\n");
}

/**
 * A Space page's purpose: the first sentence of the body's first line, where each
 * template page states what it is for. Empty when the body opens with a heading.
 */
export function pagePurpose(body: string): string {
  const line = body.split("\n", 1)[0]?.trim() ?? "";
  if (line === "" || line.startsWith("#")) return "";
  return /^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
}

/** A section at the top of a template's Space, holding its fixed pages by title. */
type SpaceSection = { title: string; purpose: string; pageTitles: readonly string[] };

/**
 * Each template Space's top level as the app builds it: the CMO's four sections, each
 * with its fixed pages, in the order the owner sees them.
 */
const SPACE_SECTIONS: Record<BotTemplateId, readonly SpaceSection[]> = {
  cmo: CMO_SECTIONS.map((section) => ({
    title: section.title,
    purpose: section.purpose,
    pageTitles: section.roles.map((role) => CMO_PAGE_TITLES[role]),
  })),
};

/**
 * A template's pages grouped into its Space's sections. Throws when a section names a
 * page the template lacks, or a page sits in no section, so the page never drifts from
 * the Space the app sets up.
 */
export function spaceSections(
  template: BotTemplate,
): { title: string; purpose: string; pages: BotTemplate["pages"] }[] {
  const sections = SPACE_SECTIONS[template.id].map((section) => ({
    title: section.title,
    purpose: section.purpose,
    pages: section.pageTitles.map((title) => {
      const page = template.pages.find((candidate) => candidate.title === title);
      if (!page) throw new Error(`Template ${template.id}: no page "${title}".`);
      return page;
    }),
  }));
  const placed = sections.flatMap((section) => section.pages);
  const loose = template.pages.find((page) => !placed.includes(page));
  if (loose) throw new Error(`Template ${template.id}: "${loose.title}" is in no section.`);
  return sections;
}

/** The type question as the app asks it: one row per template, then the blank bot. */
export function typeQuestionRows(
  templates: readonly BotTemplate[] = BOT_TEMPLATES,
  blank: BlankOption = BLANK_BOT_OPTION,
): { label: string; description: string; href: string }[] {
  return [
    ...templates.map((template) => ({
      label: template.offer,
      description: template.pitch,
      href: `#${template.id}`,
    })),
    { label: blank.label, description: blank.description, href: "#blank" },
  ];
}

function templateSectionHtml(template: BotTemplate, skills: readonly Skill[]): string {
  const id = escapeHtml(template.id);
  const chips = template.skillIds
    .map((skillId) => {
      const skill = skills.find((candidate) => candidate.id === skillId);
      if (!skill) throw new Error(`Template ${template.id}: no skill "${skillId}".`);
      return `<li><a class="soft-pill" href="/skills.html#${escapeHtml(skill.id)}">${escapeHtml(skill.name)}</a></li>`;
    })
    .join("");
  let n = 0;
  const groups = spaceSections(template)
    .map((section) => {
      const pages = section.pages
        .map((page) => {
          const purpose = pagePurpose(page.body);
          n += 1;
          return `<li><span class="page-index" aria-hidden="true">${index(n)}</span><span class="page-title">${escapeHtml(page.title)}</span>${
            purpose ? `<span class="page-purpose">${escapeHtml(purpose)}</span>` : ""
          }</li>`;
        })
        .join("\n");
      return `<div class="space-section">
        <h4 class="space-title">${escapeHtml(section.title)}</h4>
        <p>${escapeHtml(section.purpose)}</p>
        <ol class="space-pages">
${pages}
        </ol>
      </div>`;
    })
    .join("\n      ");
  return `<section class="template-section" id="${id}" aria-labelledby="${id}-title">
  <div class="wrap template">
    <div class="template-meta">
      <span class="template-mark" role="img" aria-label="${escapeHtml(template.name)}"><pixel-text>${escapeHtml(template.name)}</pixel-text></span>
      <span class="section-label">TEMPLATE</span>
      <h2 id="${id}-title">${escapeHtml(template.offer)}.</h2>
      <p class="template-pitch">${escapeHtml(template.pitch)}.</p>
      <p class="template-description">${escapeHtml(template.description)}</p>
    </div>
    <div class="template-body">
      <h3 class="section-label">TURNS ON ${plural(template.skillIds.length, "skill").toUpperCase()}</h3>
      <ul class="template-skills">${chips}</ul>
      <h3 class="section-label">SETS UP ${plural(template.pages.length, "page").toUpperCase()}</h3>
      ${groups}
    </div>
  </div>
</section>`;
}

/**
 * The bot templates page's content, between the hero (the app's own type question) and
 * the invitation: the question's rows, each a jump to its answer, then one section per
 * template in the question's order and the blank bot last. A template's section holds
 * its offer, pitch and description, the skills it turns on (each a link to its card on
 * /skills.html), and its Space's pages by section, each with its purpose.
 */
export function templateListHtml(
  templates: readonly BotTemplate[] = BOT_TEMPLATES,
  blank: BlankOption = BLANK_BOT_OPTION,
  skills: readonly Skill[] = SKILLS,
): string {
  const rows = typeQuestionRows(templates, blank)
    .map(
      (row, i) => `<li><a class="type-row" href="${escapeHtml(row.href)}">
        <span class="type-key" aria-hidden="true">${i + 1}</span>
        <span class="type-copy"><span class="type-label">${escapeHtml(row.label)}</span><span class="type-description">${escapeHtml(row.description)}</span></span>
        <svg class="icon type-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>
      </a></li>`,
    )
    .join("\n      ");
  return `<section class="type-question-section">
  <div class="wrap">
    <ol class="type-question" aria-labelledby="templates-title">
      ${rows}
    </ol>
  </div>
</section>
${templates.map((template) => templateSectionHtml(template, skills)).join("\n")}
<section class="template-section is-blank" id="blank" aria-labelledby="blank-title">
  <div class="wrap template">
    <div class="template-meta">
      <span class="template-mark">${MASCOT}</span>
      <span class="section-label">NO TEMPLATE</span>
      <h2 id="blank-title">${escapeHtml(blank.label)}.</h2>
      <p class="template-pitch">${escapeHtml(blank.description)}.</p>
    </div>
    <div class="template-body">
      <h3 class="section-label">STARTS EMPTY</h3>
      <p class="template-note">No skills or pages yet. Add skills as you go.</p>
      <a class="text-link" href="/skills.html">Browse skills <span aria-hidden="true">↗</span></a>
    </div>
  </div>
</section>`;
}
