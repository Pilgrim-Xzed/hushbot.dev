import { describe, expect, it } from "vitest";
import { CMO_PAGE_TITLES } from "./bot-templates.js";
import type { CmoSlot } from "./cmo-slots.js";
import {
  CMO_DIGEST_HEADING,
  CMO_NOTHING_DUE,
  CMO_REVIEW_DUE,
  CMO_SKILL_PAGES,
  CMO_SLOT_IDS,
  CMO_SLOT_OFFSET_MINUTES,
  CMO_SLOTS,
  channelSkill,
  findCmoSlot,
  slotInstruction,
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
  it("defines five staggered daily slots a schedule accepts", () => {
    expect(CMO_SLOTS.map((entry) => entry.id)).toEqual([...CMO_SLOT_IDS]);
    expect(
      CMO_SLOTS.map((entry) => [entry.name, entry.time, entry.effort, entry.useComputer]),
    ).toEqual([
      ["Measure", "07:00", "low", false],
      ["Search", "07:30", "medium", false],
      ["Communities", "08:00", "medium", true],
      ["Social", "08:30", "medium", false],
      ["Content", "09:00", "high", true],
    ]);
    expect(CMO_SLOTS.map((entry) => entry.skills)).toEqual([
      [],
      ["seo", "geo"],
      ["reddit", "hacker_news"],
      ["x", "linkedin"],
      ["articles"],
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
    for (const entry of CMO_SLOTS.filter((candidate) => candidate.skills.length > 0)) {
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
    expect(measure).toContain("do not present cards");
    expect(measure).not.toContain("propose_post");
    for (const entry of CMO_SLOTS) {
      const text = slotInstruction(entry, entry.skills);
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text.length).toBeLessThanOrEqual(SCHEDULE_INSTRUCTION_MAX_LENGTH);
    }
  });

  it("has Measure refresh the snapshot and record the weekly review only when the digest says it is due", () => {
    expect(CMO_REVIEW_DUE).toBe("Weekly review due");
    const measure = slotInstruction(slot("measure"), []);
    expect(measure).toBe(
      [
        "Slot Measure.",
        "Read the Product brief's ## Summary for the site URL and call site_snapshot with it; the Site snapshot page updates on its own.",
        "If the digest at the end of this message says \"Weekly review due\", read the Campaign page, then call plan_review once: what last week taught, this week's X experiment or none, each channel's posts for the week and up to five topics.",
        "Otherwise end the run. Do not propose posts and do not present cards. Claim saved only after a tool confirmed it.",
      ].join(" "),
    );
    expect(measure).toContain("If the digest at the end of this message says");
    expect(measure).toContain(`"${CMO_REVIEW_DUE}"`);
    // Code writes Results, Experiments and Campaign › This week from the review; the model never does.
    expect(measure).not.toContain("items_list");
    expect(measure).not.toContain("Aggregate results");
    expect(measure).not.toContain("Next experiment");
    // Measure's effort stays low, and its digest-era word stays, so an owner's effort survives the rewording.
    expect(slot("measure").effort).toBe("low");
    expect(slotInstruction(slot("measure"), ["x"])).toBe(measure);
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
    });
  });
});
