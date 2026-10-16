import { readFileSync } from "node:fs";
import {
  BLANK_BOT_OPTION as SUBPATH_BLANK_BOT_OPTION,
  BOT_TEMPLATES as SUBPATH_BOT_TEMPLATES,
} from "@hush/contracts/templates";
import { describe, expect, it } from "vitest";
import {
  BLANK_BOT_OPTION,
  BOT_TEMPLATE_IDS,
  BOT_TEMPLATES,
  BOT_TYPE_QUESTION,
  botTypeOptions,
  CMO_CHANGED_HEADING,
  CMO_PAGE_ROLES,
  CMO_PAGE_TITLES,
  CMO_PRIOR_KIT_BODIES,
  CMO_PROPOSALS_HEADING,
  findBotTemplate,
} from "./bot-templates.js";
import {
  QUESTION_OPTIONS_MAX,
  QUESTION_TEXT_MAX_LENGTH,
  QuestionBlockSchema,
  QuestionOptionSchema,
} from "./chat.js";
import { CMO_SKILL_PAGES, CMO_SLOTS } from "./cmo-slots.js";
import { CMO_ROLES } from "./cmo-space.js";
import { BotSchema, CreateBotInput } from "./domain.js";
import { introductionBlocks } from "./intro.js";
import { findSkill } from "./skills-catalog.js";
import { PAGE_BODY_MAX_LENGTH, PageTitleInput } from "./spaces.js";

describe("first-party bot templates", () => {
  it("connects each template to offline skills without starter kits", () => {
    expect(BOT_TEMPLATES.map((template) => template.id)).toEqual(["cmo"]);
    expect(findBotTemplate("missing")).toBeNull();
    const template = findBotTemplate("cmo")!;
    expect(template).toMatchObject({ name: "CMO", defaultName: "CMO" });
    expect(template.skillIds[0]).toBe("product_marketing");
    expect(template.skillIds).toHaveLength(12);
    expect(new Set(template.skillIds).size).toBe(template.skillIds.length);
    for (const id of template.skillIds) {
      const skill = findSkill(id)!;
      expect(skill.starter).toEqual({ tasks: [], space: null });
    }
    for (const slot of CMO_SLOTS) {
      for (const id of slot.skills) expect(template.skillIds).toContain(id);
    }
  });

  it("owns the Space: fourteen fixed pages, each opening with its purpose and stable H2s", () => {
    const template = findBotTemplate("cmo")!;
    expect(template.pages.map((page) => page.title)).toEqual([
      "Product brief",
      "Campaign",
      "Results",
      "Voice",
      "Site snapshot",
      "Search",
      "AI visibility",
      "Communities",
      "Social",
      "Fixes",
      "Media",
      "Creators",
      "Competitors",
      "Experiments",
    ]);
    expect(Object.values(CMO_PAGE_TITLES)).toEqual(template.pages.map((page) => page.title));
    for (const page of template.pages) {
      expect(PageTitleInput.parse(page.title)).toBe(page.title);
      expect(page.body.length).toBeLessThanOrEqual(PAGE_BODY_MAX_LENGTH);
      const [purpose = "", blank, heading] = page.body.split("\n");
      expect(purpose.length).toBeGreaterThan(20);
      expect(purpose.startsWith("#")).toBe(false);
      expect(blank).toBe("");
      expect(heading?.startsWith("## ")).toBe(true);
      expect(page.body.endsWith("\n")).toBe(true);
    }
    const body = (title: string) => template.pages.find((page) => page.title === title)!.body;
    expect(body("Product brief")).toContain("## Summary");
    // The browser slots' sections: a checkpoint, what to revisit and what is blocked, before the plan.
    expect(body("Campaign")).toContain(
      "## Checkpoint\n\nNot started.\n\n## Next\n\nThreads, comments and conversations to revisit, with links and dates.\n\n## Blocked\n\nPlatforms signed out or behind a human check, with the date; cleared when the owner signs in again.\n\n## Goal and plan\n",
    );
    expect(body("Voice")).toContain("## Learned from your edits\n\n## Never say\n");
    expect(body("Site snapshot")).toContain("## Changed since last run\n\n## Pages\n");
    expect(body("Communities")).toContain(
      "## Instructions\n\n## Watchlist\n\n## Rules\n\n## Cooldowns\n\n## Discord\n\nThe server link, the channels the bot may post in, the announcements and welcome channels, and the moderation scope; none until the owner writes it.\n\n## Proposals\n",
    );
    expect(body("Social")).toContain(
      "## Instructions\n\n## Channels\n\n## Next actions\n\n## Learned\n\nWhat got replies and what did not, dated.\n\n## Proposals\n",
    );
    expect(body("Creators")).toContain("## Sender\n\n## Do not contact\n\n## Shortlist\n");
    expect(body("Experiments")).toBe(
      "One change at a time: the bet, how it is measured, and what happened.\n\n## Running\n\n## Done\n",
    );
    for (const title of new Set(Object.values(CMO_SKILL_PAGES))) {
      expect(body(title)).toContain(`${CMO_CHANGED_HEADING}\n\n## Instructions`);
      expect(body(title)).toContain(`${CMO_PROPOSALS_HEADING}\n`);
    }
  });

  it("pins each page to its role's slot: the index is the page's id, so the order never changes", () => {
    const template = findBotTemplate("cmo")!;
    expect(CMO_PAGE_ROLES).toEqual(CMO_ROLES);
    expect(template.pages).toHaveLength(CMO_ROLES.length);
    for (const [index, role] of CMO_ROLES.entries()) {
      expect(CMO_PAGE_ROLES[index]).toBe(role);
      expect(template.pages[index]?.title).toBe(CMO_PAGE_TITLES[role]);
      // Roles live beside the pages, never on them: a kit page is only a title and a body.
      expect(Object.keys(template.pages[index] ?? {}).sort()).toEqual(["body", "title"]);
    }
    // Template page ids are not scoped by template: a second one needs its own namespace first.
    expect(BOT_TEMPLATE_IDS).toEqual(["cmo"]);
  });

  it("keeps the earlier kits' bodies, which no longer match today's, as written by the template", () => {
    const template = findBotTemplate("cmo")!;
    expect(CMO_PRIOR_KIT_BODIES).toHaveLength(6);
    expect(new Set(CMO_PRIOR_KIT_BODIES).size).toBe(CMO_PRIOR_KIT_BODIES.length);
    for (const body of CMO_PRIOR_KIT_BODIES) {
      expect(template.pages.map((page) => page.body)).not.toContain(body);
      expect(body.endsWith("\n")).toBe(true);
    }
    // The first kit's three pages, by the slot index core and the API tests address them with.
    expect(CMO_PRIOR_KIT_BODIES[0]).toContain("## Supported claims and sources");
    expect(CMO_PRIOR_KIT_BODIES[1]).toContain("## Drafts and review");
    expect(CMO_PRIOR_KIT_BODIES[2]).toContain("## Next experiment");
    // The kit before the browser slots' sections: the same pages minus the new headings.
    const [campaign, communities, social] = CMO_PRIOR_KIT_BODIES.slice(3);
    expect(campaign).toContain("## Checkpoint\n\nNot started.\n\n## Goal and plan\n");
    expect(campaign).not.toContain("## Next\n");
    expect(campaign).not.toContain("## Blocked");
    expect(communities).toContain("## Rules\n\n## Cooldowns\n\n## Proposals\n");
    expect(communities).not.toContain("## Discord");
    expect(social).toContain("## Channels\n\n## Next actions\n\n## Proposals\n");
    expect(social).not.toContain("## Learned");
    const body = (title: string) => template.pages.find((page) => page.title === title)!.body;
    const withoutNew = (text: string, headings: readonly string[]) =>
      headings.reduce(
        (kept, heading) => kept.replace(new RegExp(`## ${heading}\\n\\n[^\\n]*\\n\\n`), ""),
        text,
      );
    expect(withoutNew(body("Campaign"), ["Next", "Blocked"])).toBe(campaign);
    expect(withoutNew(body("Communities"), ["Discord"])).toBe(communities);
    expect(withoutNew(body("Social"), ["Learned"])).toBe(social);
  });

  it("accepts only known template identity and bounded opaque creation retry keys", () => {
    expect(
      CreateBotInput.parse({ name: "CMO", templateId: "cmo", clientNonce: "fake-request" }),
    ).toMatchObject({ templateId: "cmo", clientNonce: "fake-request" });
    expect(CreateBotInput.safeParse({ name: "CMO", templateId: "external" }).success).toBe(false);
    for (const clientNonce of ["", "x".repeat(65)])
      expect(CreateBotInput.safeParse({ name: "CMO", clientNonce }).success).toBe(false);
    const ordinary = CreateBotInput.parse({ name: "Ordinary" });
    expect(ordinary).not.toHaveProperty("templateId");
    expect(ordinary).not.toHaveProperty("clientNonce");
    expect(
      CreateBotInput.parse({
        name: "CMO",
        templateId: "cmo",
        templateSpaceId: "foreign",
        templateSetup: "ready",
      }),
    ).not.toHaveProperty("templateSpaceId");
  });

  it("keeps template links and setup state on the wire without owner identity or nonce", () => {
    const bot = BotSchema.parse({
      id: "bot",
      name: "CMO",
      description: "",
      character: "hush",
      templateId: "cmo",
      templateSpaceId: "space",
      templateSetup: "pending",
      createdAt: "2026-01-01T00:00:00.000Z",
      userId: "owner",
      clientNonce: "request",
    });
    expect(bot).toMatchObject({ templateSpaceId: "space", templateSetup: "pending" });
    expect(bot).not.toHaveProperty("userId");
    expect(bot).not.toHaveProperty("clientNonce");
  });

  it("introduces the CMO by asking for the product's website in fresh question blocks", () => {
    const bot = { name: "CMO", character: "hush", templateId: "cmo" } as const;
    const blocks = introductionBlocks(bot);
    expect(blocks[0].text).toBe(
      "Hi, I'm CMO. Show me the product and I'll read the site, write our brief, and bring it to you for review.",
    );
    expect(blocks[1].question).toBe("Your product's website?");
    expect(blocks[1].field).toEqual({ kind: "url", placeholder: "yourproduct.com" });
    expect(blocks[1].options).toEqual([
      { label: "I'll describe it instead", description: "No site, or it's private" },
    ]);
    expect(QuestionBlockSchema.parse(blocks[1])).toEqual(blocks[1]);
    blocks[1].options[0]!.label = "Changed";
    expect(introductionBlocks(bot)[1].options[0]?.label).toBe("I'll describe it instead");
    expect(introductionBlocks({ name: "Plain", character: "hush" })[1].question).toBe(
      "What would you most like help with?",
    );
  });

  it("pitches each template as a row of the type question, the blank bot last", () => {
    expect(BOT_TYPE_QUESTION).toBe("What kind of bot?");
    expect(BOT_TYPE_QUESTION.length).toBeLessThanOrEqual(QUESTION_TEXT_MAX_LENGTH);
    expect(findBotTemplate("cmo")).toMatchObject({
      offer: "Run my marketing",
      pitch: "Plans campaigns, publishes, and follows up with your community",
    });
    expect(BLANK_BOT_OPTION).toEqual({
      label: "Help with anything",
      description: "Research, documents, inbox and calendar",
    });
    const options = botTypeOptions();
    expect(options).toEqual([
      {
        label: "Run my marketing",
        description: "Plans campaigns, publishes, and follows up with your community",
      },
      BLANK_BOT_OPTION,
    ]);
    expect(options.length).toBeLessThanOrEqual(QUESTION_OPTIONS_MAX);
    for (const option of options) expect(QuestionOptionSchema.parse(option)).toEqual(option);
    expect(options[0]).not.toBe(botTypeOptions()[0]);
    expect(options.at(-1)).not.toBe(BLANK_BOT_OPTION);
  });

  it("is importable as a zod-free subpath", () => {
    expect(SUBPATH_BOT_TEMPLATES).toBe(BOT_TEMPLATES);
    expect(SUBPATH_BLANK_BOT_OPTION).toBe(BLANK_BOT_OPTION);
    // Only type imports and type re-exports: anything else could pull zod in at runtime.
    const source = readFileSync(new URL("./bot-templates.ts", import.meta.url), "utf8");
    const links =
      source.match(/^(?:(?:import|export)\b[^;"'`]*?\bfrom\s*|import\s*)["'][^"']+["']/gm) ?? [];
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((link) => !/^(?:import|export) type\b/.test(link))).toEqual([]);
  });
});
