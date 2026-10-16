import { describe, expect, it } from "vitest";
import { CMO_PAGE_TITLES } from "./bot-templates.js";
import type { CmoSlot } from "./cmo-slots.js";
import {
  CMO_DIGEST_HEADING,
  CMO_NOTHING_DUE,
  CMO_SKILL_PAGES,
  CMO_SLOT_IDS,
  CMO_SLOT_OFFSET_MINUTES,
  CMO_SLOTS,
  channelSkill,
  cmoBrowserChannels,
  findCmoSlot,
  priorBrowserSlotInstruction,
  slotInstruction,
  slotInstructionChannels,
  slotMinuteOffset,
  slotTime,
} from "./cmo-slots.js";
import {
  CreateScheduleInput,
  SCHEDULE_INSTRUCTION_MAX_LENGTH,
  ScheduleDaysSchema,
  TimeOfDaySchema,
} from "./schedules.js";
import { findSkill } from "./skills-catalog.js";

const slot = (id: string): CmoSlot => findCmoSlot(id)!;

describe("CMO slots", () => {
  it("defines preparation slots and separately authorized browser slots", () => {
    expect(CMO_SLOTS.map((entry) => entry.id)).toEqual([...CMO_SLOT_IDS]);
    expect(
      CMO_SLOTS.map((entry) => [entry.name, entry.time, entry.effort, entry.useComputer]),
    ).toEqual([
      ["Measure", "07:00", "low", false],
      ["Search", "07:30", "medium", false],
      ["Communities", "08:00", "medium", true],
      ["Social", "08:30", "medium", false],
      ["Content", "09:00", "high", true],
      ["Growth", "10:00", "high", true],
      ["Follow-up", "16:00", "high", true],
    ]);
    expect(CMO_SLOTS.map((entry) => entry.skills)).toEqual([
      [],
      ["seo", "geo"],
      ["reddit", "hacker_news"],
      ["x", "linkedin"],
      ["articles"],
      ["social_growth"],
      ["social_growth"],
    ]);
    expect(slot("content").days).toEqual(["tue", "thu", "sat"]);
    for (const entry of CMO_SLOTS) {
      expect(entry.freshStart).toBe(true);
      expect(entry.days.length === 7 || entry.id === "content").toBe(true);
      expect(ScheduleDaysSchema.parse(entry.days)).toEqual(entry.days);
      expect(TimeOfDaySchema.parse(entry.time)).toBe(entry.time);
      for (const skill of entry.skills) expect(findSkill(skill)).not.toBeNull();
      expect(
        CreateScheduleInput.safeParse({
          botId: "b1",
          instruction: slotInstruction(entry, entry.skills),
          days: [...entry.days],
          time: slotTime(entry, "owner"),
          timeZone: "UTC",
          effort: entry.effort,
          useComputer: entry.useComputer,
          freshStart: entry.freshStart,
        }).success,
      ).toBe(true);
    }
    expect(findCmoSlot("nope")).toBeNull();
  });

  it("maps a plan's channel ids to channel skills, forgivingly", () => {
    for (const [channel, skill] of [
      ["x", "x"],
      ["Twitter", "x"],
      ["X / Twitter", null],
      ["linkedin", "linkedin"],
      ["LinkedIn", "linkedin"],
      ["reddit", "reddit"],
      ["hacker_news", "hacker_news"],
      ["Hacker News", "hacker_news"],
      ["hn", "hacker_news"],
      ["show-hn", "hacker_news"],
      ["articles", "articles"],
      ["blog", "articles"],
      ["content", "articles"],
      ["seo content", "articles"],
      ["seo", "seo"],
      ["geo", "geo"],
      ["ai-visibility", "geo"],
      ["AI search", "geo"],
      ["site_fixes", "site_fixes"],
      ["coding", "site_fixes"],
      ["technical seo", "site_fixes"],
      ["ugc", "ugc_video"],
      ["video", "ugc_video"],
      ["influencers", "influencer"],
      ["creators", "influencer"],
      ["email", null],
      ["", null],
      ["__proto__", null],
      ["constructor", null],
    ] as const) {
      expect(channelSkill(channel)).toBe(skill);
    }
  });

  it("spreads owners over twenty minutes with a stable offset", () => {
    expect(CMO_SLOT_OFFSET_MINUTES).toBe(20);
    const seen = new Set<number>();
    for (let index = 0; index < 200; index += 1) {
      const offset = slotMinuteOffset(`user-${index}`);
      expect(Number.isInteger(offset)).toBe(true);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(20);
      expect(slotMinuteOffset(`user-${index}`)).toBe(offset);
      seen.add(offset);
    }
    expect(seen.size).toBeGreaterThan(10);
    expect(slotMinuteOffset("")).toBeGreaterThanOrEqual(0);
    const offset = slotMinuteOffset("owner");
    const [hours, minutes] = slotTime(slot("measure"), "owner").split(":").map(Number);
    expect(hours! * 60 + minutes!).toBe(7 * 60 + offset);
    expect(slotTime({ time: "23:55" }, "owner")).toMatch(/^(23:5\d|00:[01]\d)$/);
  });

  it("writes a slot instruction that reads first, follows the digest and proposes into the Feed", () => {
    expect([CMO_DIGEST_HEADING, CMO_NOTHING_DUE]).toEqual([
      "Since your last run",
      "Nothing is due.",
    ]);
    const social = slotInstruction(slot("social"), ["x", "linkedin", "seo"]);
    expect(social).toBe(
      [
        "Slot Social. First read the Product brief's ## Summary and the Voice page.",
        'Read "Since your last run" at the end of this message; if it says "Nothing is due.", end the run.',
        "Otherwise, for each of x, linkedin the digest marks due: skill_read it and follow its daily routine.",
        "Propose each post with propose_post and each finished article with propose_article (under a drafts grant, publish_draft); never present a card and never write posts as page text. Stay within the limits the digest states.",
        "Claim saved, sent or published only after a tool confirmed it.",
      ].join(" "),
    );
    expect(social).not.toContain("seo");
    for (const entry of CMO_SLOTS.filter(
      (candidate) => candidate.skills.length > 0 && !candidate.browserExecution,
    )) {
      const text = slotInstruction(entry, entry.skills);
      expect(text).toContain("propose_post");
      expect(text).toContain("propose_article");
      expect(text).toContain(`"${CMO_DIGEST_HEADING}"`);
      expect(text).toContain(`"${CMO_NOTHING_DUE}"`);
      // Posts no longer queue as page text for a later chat turn.
      expect(text).not.toContain("## Proposals");
      expect(text).not.toContain("## Changed since last run");
      expect(text).not.toMatch(/cannot be shown|next chat turn/);
    }
    expect(slotInstruction(slot("search"), ["geo"])).toContain("for each of geo the digest");
    expect(slotInstruction(slot("communities"), ["reddit", "hacker_news"])).toContain(
      "for each of reddit, hacker_news the digest",
    );
    expect(slotInstruction(slot("social"), [])).toBe(
      "Slot Social. No skill is enabled for this slot; end the run.",
    );
    const measure = slotInstruction(slot("measure"), []);
    expect(measure).toContain("site_snapshot");
    expect(measure).toContain("items_list");
    expect(measure).toContain("Results");
    expect(measure).toContain("do not present cards");
    expect(measure).not.toContain("propose_post");
    for (const entry of CMO_SLOTS) {
      const text = slotInstruction(entry, entry.skills);
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text.length).toBeLessThanOrEqual(SCHEDULE_INSTRUCTION_MAX_LENGTH);
    }
  });

  it("gives every channel skill a page in the CMO Space", () => {
    expect(CMO_SKILL_PAGES).toEqual({
      seo: CMO_PAGE_TITLES.search,
      geo: CMO_PAGE_TITLES.geo,
      reddit: CMO_PAGE_TITLES.communities,
      hacker_news: CMO_PAGE_TITLES.communities,
      x: CMO_PAGE_TITLES.social,
      linkedin: CMO_PAGE_TITLES.social,
      articles: CMO_PAGE_TITLES.media,
      site_fixes: CMO_PAGE_TITLES.fixes,
      ugc_video: CMO_PAGE_TITLES.media,
      influencer: CMO_PAGE_TITLES.creators,
      social_growth: CMO_PAGE_TITLES.social,
    });
  });

  it("scopes browser execution to explicit supported platforms and reserves before submission", () => {
    expect(
      cmoBrowserChannels([
        { id: "Twitter" },
        { id: "threads" },
        { id: "discord" },
        { id: "mail" },
        { id: "__proto__" },
      ]),
    ).toEqual(["x", "threads", "discord"]);
    for (const id of ["growth", "engagement"]) {
      expect(slotInstruction(slot(id), ["social_growth"])).toContain(
        "No browser publishing is authorized",
      );
      const instruction = slotInstruction(slot(id), ["social_growth"], ["threads", "discord"]);
      expect(instruction.startsWith(`Slot ${slot(id).name}. `)).toBe(true);
      expect(instruction).toContain("channels only: threads, discord");
      expect(instruction).toContain("sendAllowed is true");
      expect(instruction).toContain("browser_activity_record");
      expect(instruction).toContain("never blindly retry");
      expect(instruction).not.toContain("propose_post");
      expect(instruction.length).toBeLessThanOrEqual(4000);
      expect(instruction.length).toBeLessThanOrEqual(SCHEDULE_INSTRUCTION_MAX_LENGTH);
      // The scope reads back exactly, in catalog order, from the saved text alone.
      expect(slotInstructionChannels(instruction)).toEqual(["threads", "discord"]);
      // The playbook and sheets sit in the system prompt and the digest carries the journal: no skill_read.
      expect(instruction).toContain(
        "Your instructions carry the social_growth playbook and each platform's sheet; the digest at the end of this message carries your page ids, today's use against the caps, what to reconcile and where to follow up. Use the signed-in browser to carry out the campaign without per-action approval.",
      );
      expect(instruction).toContain(
        "If a platform is signed out or shows a human check, write it under Campaign ## Blocked and continue with the others; request the needed app once, at the end of the run.",
      );
      expect(instruction).not.toContain("skill_read");
      expect(instruction).not.toContain("Stay quiet");
      expect(instruction).not.toContain("Stop on lost access");
      // The sentences that did not change: priority, reserve and record, honesty and no spend, the Feed.
      expect(instruction).toContain(
        id === "engagement"
          ? "Prioritize comments on our posts, unanswered product questions, and Discord community support. Resume pending conversations before discovering new ones."
          : "Prioritize qualified demand, relevant communities, useful native posts, product demonstrations and conversations that help people try the product.",
      );
      expect(instruction).toContain(
        "Identify our product affiliation honestly; never invent customers, experiences or results. No paid spend or unsolicited bulk messages is authorized by this schedule.",
      );
      expect(instruction).toContain(
        "The Feed is a separate workflow: never bypass its approvals or resend a queued item.",
      );
    }
  });

  it("still writes the previous browser-slot instruction verbatim, so core can upgrade stored schedules", () => {
    const growth = slot("growth");
    const prior = priorBrowserSlotInstruction(growth, ["threads", "discord"]);
    expect(prior).toBe(
      [
        "Slot Growth. Your owner authorized recurring publishing and replies for the approved campaign on these channels only: threads, discord.",
        "Read skill_read social_growth, then Product brief, Campaign, Voice and the browser activity journal before acting. Use the signed-in browser to carry out the campaign without per-action approval.",
        "Prioritize qualified demand, relevant communities, useful native posts, product demonstrations and conversations that help people try the product.",
        "Reserve each external submission with browser_activity_begin; submit only when sendAllowed is true. Verify the visible result and record it with browser_activity_record. Reconcile uncertain submissions before doing more; never blindly retry.",
        "Respect current community rules and the owner's campaign constraints. Identify our product affiliation honestly; never invent customers, experiences or results. No paid spend or unsolicited bulk messages is authorized by this schedule.",
        "The Feed is a separate workflow: never bypass its approvals or resend a queued item. Save a short checkpoint and aggregate outcomes in Campaign and Results; no audience profiles or personal details. Stay quiet when nothing useful changed. Stop on lost access or human checks and request the needed app once.",
      ].join(" "),
    );
    expect(priorBrowserSlotInstruction(slot("engagement"), ["x"])).toContain(
      "Slot Follow-up. Your owner authorized recurring publishing and replies for the approved campaign on these channels only: x. Read skill_read social_growth, then Product brief, Campaign, Voice and the browser activity journal before acting. Use the signed-in browser to carry out the campaign without per-action approval. Prioritize comments on our posts, unanswered product questions, and Discord community support. Resume pending conversations before discovering new ones.",
    );
    for (const id of ["growth", "engagement"]) {
      const channels = ["x", "reddit", "discord"] as const;
      const previous = priorBrowserSlotInstruction(slot(id), channels);
      expect(previous).not.toBe(slotInstruction(slot(id), ["social_growth"], channels));
      expect(slotInstructionChannels(previous)).toEqual([...channels]);
      expect(previous.length).toBeLessThanOrEqual(SCHEDULE_INSTRUCTION_MAX_LENGTH);
      // Without channels both versions end the run the same way.
      expect(priorBrowserSlotInstruction(slot(id), [])).toBe(
        slotInstruction(slot(id), ["social_growth"], []),
      );
    }
  });

  it("reads no channels out of an instruction that grants none", () => {
    expect(slotInstructionChannels(slotInstruction(slot("growth"), ["social_growth"]))).toEqual([]);
    expect(slotInstructionChannels(slotInstruction(slot("social"), ["x"]))).toEqual([]);
    expect(slotInstructionChannels("Post on these channels only: mail, x.")).toEqual(["x"]);
    expect(slotInstructionChannels("")).toEqual([]);
  });
});
