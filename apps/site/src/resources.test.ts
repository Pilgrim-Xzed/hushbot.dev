import { readFileSync } from "node:fs";
import type { Skill } from "@hush/contracts/skills";
import { SKILLS } from "@hush/contracts/skills";
import type { BotTemplate } from "@hush/contracts/templates";
import {
  BLANK_BOT_OPTION,
  BOT_TEMPLATES,
  BOT_TYPE_QUESTION,
  botTypeOptions,
} from "@hush/contracts/templates";
import { expect, test } from "vitest";
import { escapeHtml as esc } from "./plans";
import {
  pagePurpose,
  playbookHtml,
  SKILL_USE_CHIPS,
  skillGroups,
  skillListHtml,
  spaceSections,
  starterKitLine,
  templateListHtml,
  typeQuestionRows,
} from "./resources";

const shell = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const icons = readFileSync(new URL("./partials/icons.html", import.meta.url), "utf8");

const ids = (html: string) => [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
const cmo = BOT_TEMPLATES[0] as BotTemplate;
const chief = SKILLS[0] as Skill;

test("the skills page shows every skill in the catalog once, under its own id", () => {
  const html = skillListHtml();
  for (const skill of SKILLS) {
    expect(html).toContain(
      `<li class="skill-card" id="${skill.id}">\n  <h3><a href="#${skill.id}">${esc(skill.name)}<span class="skill-hash" aria-hidden="true">#</span></a></h3>`,
    );
    expect(html).toContain(`<p>${esc(skill.description)}</p>`);
    expect(html).toContain(`<details class="skill-playbook" id="${skill.id}-playbook">`);
  }
  expect(html.match(/<li class="skill-card"/g)).toHaveLength(SKILLS.length);
  const all = ids(html);
  expect(new Set(all).size).toBe(all.length);
});

test("everyday skills come first, then the skills each template turns on, in catalog order", () => {
  const groups = skillGroups();
  expect(groups.map((group) => group.id)).toEqual(["skills", "cmo-skills"]);
  const [everyday, marketing] = groups;
  expect(marketing?.skills.map((skill) => skill.id)).toEqual(
    SKILLS.filter((skill) => cmo.skillIds.includes(skill.id)).map((skill) => skill.id),
  );
  expect(everyday?.skills.map((skill) => skill.id)).toEqual(
    SKILLS.filter((skill) => !cmo.skillIds.includes(skill.id)).map((skill) => skill.id),
  );
  expect(everyday?.title).toBe(`${BLANK_BOT_OPTION.label}.`);
  expect(marketing?.title).toBe(`${cmo.offer}.`);
  expect(marketing?.link?.href).toBe("/templates.html#cmo");
});

test("each skill's uses are chips in the app's words, with a glyph the page defines", () => {
  const html = skillListHtml();
  const page = `${icons}${html}`;
  for (const { label, icon } of Object.values(SKILL_USE_CHIPS)) {
    expect(html).toContain(`<use href="#${icon}"/></svg>${label}`);
    expect(page).toContain(`<symbol id="${icon}" viewBox="0 0 24 24">`);
  }
  expect(SKILL_USE_CHIPS.asks_you.label).toBe("Asks you");
  const card = html.slice(
    html.indexOf(`id="${chief.id}"`),
    html.indexOf("</ul>", html.indexOf(`id="${chief.id}"`)),
  );
  expect(card.match(/<li class="soft-pill">/g)).toHaveLength(chief.uses.length);
});

test("a starter kit reads as one short line, and a skill without one shows none", () => {
  expect(starterKitLine(chief)).toBe(
    `${chief.starter.tasks.length} task · ${chief.starter.space?.name} space`,
  );
  const researcher = SKILLS.find((skill) => skill.id === "researcher") as Skill;
  expect(starterKitLine(researcher)).toBe("Research space");
  const seo = SKILLS.find((skill) => skill.id === "seo") as Skill;
  expect(starterKitLine(seo)).toBeNull();
  const html = skillListHtml();
  const seoCard = html.slice(html.indexOf('id="seo"'), html.indexOf('id="seo-playbook"'));
  expect(seoCard).not.toContain("Starter kit");
});

test("playbooks render without the title the card already shows, headings below the card's", () => {
  for (const skill of SKILLS) {
    const html = playbookHtml(skill);
    expect(html).not.toMatch(/<h[1-3]>/);
    expect(html).not.toContain(`<h4>${esc(skill.name)}</h4>`);
    expect(html.length).toBeGreaterThan(0);
  }
  expect(playbookHtml(chief)).toContain("<h4>How to work</h4>");
});

test("a playbook's references to a page's sections read as code, never as stray markdown", () => {
  for (const skill of SKILLS) {
    const text = playbookHtml(skill).replace(/<code>[^<]*<\/code>/g, "");
    expect(text, skill.id).not.toContain("## ");
  }
  const reddit = SKILLS.find((skill) => skill.id === "reddit");
  expect(reddit && playbookHtml(reddit)).toContain(
    "(<code>## Summary</code>) and <strong>Voice</strong>",
  );
  expect(reddit && playbookHtml(reddit)).toContain(
    "<code>## Rules</code> and <code>## Cooldowns</code>",
  );
});

test("everything from the catalog is escaped, playbooks included", () => {
  const hostile: Skill = {
    ...chief,
    id: chief.id,
    name: `<b>"Chief"</b>`,
    description: `Plans & <script>alert(1)</script>`,
    playbook: `# <b>"Chief"</b>\n\nRead <img src=x onerror=alert(1)> and [this](javascript:alert(1)).\n\n## <i>Ask</i>\n\n- one`,
  };
  const html = skillListHtml([hostile], [], BLANK_BOT_OPTION);
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain("<b>");
  expect(html).not.toContain("javascript:");
  expect(html).toContain("&lt;b&gt;&quot;Chief&quot;&lt;/b&gt;");
  expect(html).toContain("Plans &amp; &lt;script&gt;");
  expect(html).toContain("<h4>&lt;i&gt;Ask&lt;/i&gt;</h4>");

  const template: BotTemplate = {
    ...cmo,
    offer: `Run <my> "marketing"`,
    pitch: "R&D first",
    description: "<svg onload=alert(1)>",
  };
  const blank = { label: "<u>Blank</u>", description: `"quoted"` };
  const page = templateListHtml([template], blank);
  expect(page).not.toContain("<my>");
  expect(page).not.toContain("<svg onload");
  expect(page).not.toContain("<u>");
  expect(page).toContain("Run &lt;my&gt; &quot;marketing&quot;");
  expect(page).toContain("R&amp;D first");
  expect(page).toContain("&lt;u&gt;Blank&lt;/u&gt;");
});

test("the templates page asks the app's own question, its rows a jump to each answer", () => {
  expect(shell("templates.html")).toContain(`<h1 id="templates-title">${BOT_TYPE_QUESTION}</h1>`);
  const rows = typeQuestionRows();
  expect(rows.map(({ label, description }) => ({ label, description }))).toEqual(botTypeOptions());
  const html = templateListHtml();
  expect(html).toContain('<ol class="type-question" aria-labelledby="templates-title">');
  for (const row of rows) {
    expect(html).toContain(`<li><a class="type-row" href="${row.href}">`);
    expect(ids(html)).toContain(row.href.slice(1));
  }
});

test("every template shows, then the blank bot, each under its own id", () => {
  const html = templateListHtml();
  for (const template of BOT_TEMPLATES) {
    expect(html).toContain(`<section class="template-section" id="${template.id}"`);
    expect(html).toContain(`<h2 id="${template.id}-title">${esc(template.offer)}.</h2>`);
    expect(html).toContain(`<p class="template-pitch">${esc(template.pitch)}.</p>`);
    expect(html).toContain(`<p class="template-description">${esc(template.description)}</p>`);
    expect(html).toContain(`<pixel-text>${esc(template.name)}</pixel-text>`);
  }
  expect(html).toContain(`<h2 id="blank-title">${esc(BLANK_BOT_OPTION.label)}.</h2>`);
  expect(html.indexOf('id="blank"')).toBeGreaterThan(
    html.lastIndexOf('class="template-section" id="'),
  );
  const all = ids(html);
  expect(new Set(all).size).toBe(all.length);
});

test("a template's skill chips link to cards that exist on the skills page", () => {
  const skillIds = new Set(ids(skillListHtml()));
  const html = templateListHtml();
  const links = [...html.matchAll(/href="\/skills\.html#([^"]+)"/g)].map((match) => match[1]);
  expect(links).toEqual(BOT_TEMPLATES.flatMap((template) => template.skillIds));
  for (const id of links) expect(skillIds.has(id ?? "")).toBe(true);
  expect(() => templateListHtml(BOT_TEMPLATES, BLANK_BOT_OPTION, [chief])).toThrow(/no skill/);
});

test("a template's pages show once each, by the Space's sections, with their purposes", () => {
  const sections = spaceSections(cmo);
  expect(sections.map((section) => section.title)).toEqual([
    "Strategy",
    "Channels",
    "Content",
    "Measure",
  ]);
  const shown = sections.flatMap((section) => section.pages);
  expect(shown).toHaveLength(cmo.pages.length);
  expect(new Set(shown).size).toBe(cmo.pages.length);
  const html = templateListHtml();
  for (const page of cmo.pages) {
    expect(html.split(`<span class="page-title">${esc(page.title)}</span>`)).toHaveLength(2);
    const purpose = pagePurpose(page.body);
    expect(purpose).not.toBe("");
    expect(html).toContain(`<span class="page-purpose">${esc(purpose)}</span>`);
  }
  expect(html).toContain(`SETS UP ${cmo.pages.length} PAGES`);
  expect(html).toContain(`TURNS ON ${cmo.skillIds.length} SKILLS`);
  const missing: BotTemplate = { ...cmo, pages: cmo.pages.slice(1) };
  expect(() => spaceSections(missing)).toThrow(/no page/);
  const extra: BotTemplate = { ...cmo, pages: [...cmo.pages, { title: "Stray", body: "" }] };
  expect(() => spaceSections(extra)).toThrow(/in no section/);
});

test("a page's purpose is the first sentence of its opening line", () => {
  expect(pagePurpose("How the owner sounds, learned from their edits.\n\n## Voice")).toBe(
    "How the owner sounds, learned from their edits.",
  );
  expect(pagePurpose("One change at a time. Then measure it.\n")).toBe("One change at a time.");
  expect(pagePurpose("Version 1.5 is out")).toBe("Version 1.5 is out");
  expect(pagePurpose("## Heading first\n\nBody.")).toBe("");
  expect(pagePurpose("")).toBe("");
});

test("both pages render the same from the same catalogs", () => {
  expect(skillListHtml()).toBe(skillListHtml());
  expect(templateListHtml()).toBe(templateListHtml());
});
