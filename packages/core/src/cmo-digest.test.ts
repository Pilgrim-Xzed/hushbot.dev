import { CMO_DIGEST_HEADING, CMO_NOTHING_DUE, CMO_PAGE_TITLES, findCmoSlot } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { DigestAutopilot } from "./cmo-digest.js";
import { CMO_DIGEST_MAX_LENGTH, CMO_DIGEST_SITE_LINES_MAX, slotDigest } from "./cmo-digest.js";
import type { Bot, MarketingItem } from "./domain.js";
import { snapshotCheckedLine } from "./jobs/site-snapshot.js";
import { createBotLocks } from "./locks.js";
import { marketingBodyHash } from "./marketing-items.js";
import { createMemoryRepos } from "./memory.js";
import { createBot } from "./services.js";
import { seedEntitlement } from "./test-support.js";

// A Sunday, so the page skills' weekly look is not due on its own.
const NOW = new Date("2026-10-11T08:30:00.000Z");
const SINCE = new Date("2026-10-10T08:30:00.000Z");
const HOUR = 3_600_000;
const SECRET_BODY = "Fictional copy that must never reach the digest.";

async function setup() {
  const repos = createMemoryRepos();
  const { teamId } = await seedEntitlement(repos, "owner");
  const created = await createBot(
    { repos, now: () => NOW, locks: createBotLocks() },
    { userId: "owner", name: "CMO", templateId: "cmo", clientNonce: "cmo" },
  );
  const bot = (await repos.bots.findById(created.id)) as Bot;
  let seq = 0;
  const item = (over: Partial<MarketingItem>): Promise<void> => {
    seq += 1;
    return repos.marketingItems.create({
      id: `item-${seq}`,
      botId: bot.id,
      kind: "post",
      channel: "x",
      status: "proposed",
      path: "api",
      destinationId: "conn-1:account",
      title: "Fictional title never shown",
      body: SECRET_BODY,
      bodyHash: marketingBodyHash(SECRET_BODY),
      // The bot's proposal: the copy it proposed is kept.
      proposedHash: marketingBodyHash(SECRET_BODY),
      checks: [],
      metrics: [],
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    });
  };
  const writeSite = async (body: string, updatedAt: Date) => {
    const pages = await repos.pages.listBySpace(teamId, bot.templateSpaceId!);
    const site = pages.find((page) => page.title === CMO_PAGE_TITLES.site)!;
    await repos.pages.update(
      { ...site, body, revision: site.revision + 1, updatedAt },
      site.revision,
    );
  };
  /** The page as the snapshot job writes it at `checkedAt`; another write may move `updatedAt` on. */
  const siteChanged = (lines: readonly string[], checkedAt = NOW, updatedAt = checkedAt) =>
    writeSite(
      `What the site looks like.\n\n## Changed since last run\n\n${snapshotCheckedLine(checkedAt)}\n\n${lines.join("\n")}\n\n## Pages\n`,
      updatedAt,
    );
  const digest = (
    slotId: string,
    enabledSkills: Parameters<typeof slotDigest>[1]["enabledSkills"],
    now = NOW,
    autopilot?: readonly DigestAutopilot[],
  ) =>
    slotDigest(
      { repos },
      {
        bot,
        slot: findCmoSlot(slotId)!,
        enabledSkills,
        since: SINCE,
        now,
        timeZone: "UTC",
        ...(autopilot ? { autopilot } : {}),
      },
    );
  return { repos, bot, item, siteChanged, writeSite, digest };
}

describe("slotDigest", () => {
  it("marks each enabled skill of the slot due, not due or full", async () => {
    const t = await setup();
    expect(await t.digest("social", ["x", "linkedin"])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: due, up to 3 today.",
        "- LinkedIn: due, up to 1 today.",
      ].join("\n"),
    );
    // One X proposal today; LinkedIn's one is made.
    await t.item({});
    await t.item({ channel: "linkedin" });
    expect(await t.digest("social", ["x", "linkedin"])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: due, up to 2 today.",
        "- LinkedIn: not due, 1 proposed today.",
      ].join("\n"),
    );
    // Three X proposals still waiting from yesterday: full, whatever today's count.
    for (let index = 0; index < 2; index += 1) {
      await t.item({ createdAt: new Date(NOW.getTime() - 20 * HOUR) });
    }
    expect(await t.digest("social", ["x"])).toBe(`${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`);
    expect(await t.digest("social", ["x", "linkedin"])).toBe(
      `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`,
    );
    // A disabled skill gets no line.
    expect(await t.digest("communities", ["reddit"])).toBe(
      `${CMO_DIGEST_HEADING}:\n- Reddit: due, up to 2 today, 1 per subreddit.`,
    );
  });

  it("says the full channel's count, and an article that waits", async () => {
    const t = await setup();
    for (let index = 0; index < 3; index += 1) {
      await t.item({ createdAt: new Date(NOW.getTime() - 30 * HOUR), status: "waiting" });
    }
    expect(await t.digest("social", ["x", "linkedin"])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: full, 3 wait for your owner; propose nothing.",
        "- LinkedIn: due, up to 1 today.",
      ].join("\n"),
    );
    expect(await t.digest("content", ["articles"])).toBe(
      `${CMO_DIGEST_HEADING}:\n- Articles: due, up to 1 today.`,
    );
    await t.item({
      kind: "article",
      channel: "cms",
      createdAt: new Date(NOW.getTime() - 30 * HOUR),
    });
    expect(await t.digest("content", ["articles"])).toBe(
      `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`,
    );
  });

  it("lets proposals past their expiry hold nothing back, as propose_post does", async () => {
    const t = await setup();
    // Three X proposals and an article, all past their expiry: the Measure slot has yet to mark them.
    for (let index = 0; index < 3; index += 1) {
      await t.item({ createdAt: new Date(NOW.getTime() - 80 * HOUR) });
    }
    await t.item({
      kind: "article",
      channel: "cms",
      createdAt: new Date(NOW.getTime() - 8 * 24 * HOUR),
    });
    expect(await t.digest("social", ["x"])).toBe(
      `${CMO_DIGEST_HEADING}:\n- X: due, up to 3 today.`,
    );
    expect(await t.digest("content", ["articles"])).toBe(
      `${CMO_DIGEST_HEADING}:\n- Articles: due, up to 1 today.`,
    );
  });

  it("carries up to eight site changes and makes the page skills due on them", async () => {
    const t = await setup();
    // No change: Search has nothing to do on a Sunday.
    expect(await t.digest("search", ["seo", "geo"])).toBe(
      `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`,
    );
    // Changes from before the last run do not count again.
    await t.siteChanged(["- New: https://example.com/old"], new Date(SINCE.getTime() - HOUR));
    expect(await t.digest("search", ["seo"])).toBe(`${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`);
    await t.siteChanged(
      Array.from({ length: 10 }, (_, index) => `- New: https://example.com/page-${index}`),
    );
    const digest = await t.digest("search", ["seo", "geo"]);
    const site = digest.split("\n").filter((line) => line.startsWith("- Site: "));
    expect(site).toHaveLength(CMO_DIGEST_SITE_LINES_MAX);
    expect(site[0]).toBe("- Site: New: https://example.com/page-0");
    expect(digest).toContain("- Search: due.");
    expect(digest).toContain("- AI visibility: due.");
    // Monday is the page skills' weekly look, changed site or not.
    const fresh = await setup();
    const monday = new Date("2026-10-12T07:30:00.000Z");
    expect(await fresh.digest("search", ["seo"], monday)).toBe(
      `${CMO_DIGEST_HEADING}:\n- Search: due.`,
    );
    expect(await fresh.digest("communities", ["hacker_news"], monday)).toBe(
      `${CMO_DIGEST_HEADING}:\n- Hacker News: due, a checklist only; no text to post.`,
    );
  });

  it("dates site changes by the snapshot job's own line, never by a later write to the page", async () => {
    const t = await setup();
    // Changes from before the last run; the vitals job wrote its reading into the page today.
    await t.siteChanged(["- New: https://example.com/old"], new Date(SINCE.getTime() - HOUR), NOW);
    expect(await t.digest("search", ["seo"])).toBe(`${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`);
    // A page without the line (from before it, or edited away) dates nothing.
    await t.writeSite(
      "What the site looks like.\n\n## Changed since last run\n\n- New: https://example.com/a\n\n## Pages\n",
      NOW,
    );
    expect(await t.digest("search", ["seo"])).toBe(`${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`);
    // Written by the job since the last run: its changes count, and its own line is none.
    await t.siteChanged(["- New: https://example.com/new"]);
    expect(await t.digest("search", ["seo"])).toBe(
      `${CMO_DIGEST_HEADING}:\n- Site: New: https://example.com/new\n- Search: due.`,
    );
  });

  it("counts what happened since the last run and the owner's edits, never a body", async () => {
    const t = await setup();
    const earlier = new Date(SINCE.getTime() + HOUR);
    await t.item({ status: "published", publishedAt: earlier, createdAt: earlier });
    await t.item({ status: "published", publishedAt: earlier, createdAt: earlier });
    await t.item({
      status: "published",
      publishedAt: new Date(SINCE.getTime() - HOUR),
      checks: [{ at: earlier, state: "removed" }],
      createdAt: new Date(SINCE.getTime() - 48 * HOUR),
    });
    await t.item({ status: "skipped", updatedAt: earlier, createdAt: earlier });
    await t.item({
      status: "authorized",
      proposedHash: "b".repeat(64),
      approvedAt: earlier,
      updatedAt: earlier,
      createdAt: earlier,
    });
    const digest = await t.digest("social", ["x"]);
    expect(digest).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: due, up to 3 today.",
        "- 2 published · 1 removed · 1 skipped by your owner",
        "- Your owner edited 1 post; read Voice.",
      ].join("\n"),
    );
    expect(digest).not.toContain("Fictional");
  });

  it("stays within its length, site lines giving way first", async () => {
    const t = await setup();
    await t.siteChanged(
      Array.from(
        { length: 12 },
        (_, index) => `- Changed: https://example.com/${"long-path-".repeat(20)}${index} (title)`,
      ),
    );
    const digest = await t.digest("search", ["seo", "geo"]);
    expect(digest.length).toBeLessThanOrEqual(CMO_DIGEST_MAX_LENGTH);
    expect(digest).toContain("- Search: due.");
    expect(digest).toContain("- AI visibility: due.");
  });

  it("states the autopilot's limits, queue and holds for a channel under a mandate", async () => {
    const t = await setup();
    const x = { channel: "x" as const, cap: 2, sentToday: 1, queued: 1, paused: false };
    // One proposal made today (now queued); max(3, 2) a day, and the queue takes one more.
    await t.item({ status: "scheduled", grantId: "mandate-x" });
    expect(await t.digest("social", ["x"], NOW, [x])).toBe(
      `${CMO_DIGEST_HEADING}:\n- X: autopilot, 1 of 2 today, 1 queued; propose up to 1.`,
    );
    // Under a five-a-day mandate the day's limit is the cap.
    expect(await t.digest("social", ["x"], NOW, [{ ...x, cap: 5 }])).toBe(
      `${CMO_DIGEST_HEADING}:\n- X: autopilot, 1 of 5 today, 1 queued; propose up to 4.`,
    );
    // A full queue proposes nothing, whatever the day's count.
    expect(await t.digest("social", ["x"], NOW, [{ ...x, queued: 2 }])).toBe(
      `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`,
    );
    expect(
      await t.digest("social", ["x", "linkedin"], NOW, [{ ...x, queued: 2, sentToday: 0 }]),
    ).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: autopilot full, 2 queued; propose nothing.",
        "- LinkedIn: due, up to 1 today.",
      ].join("\n"),
    );
    // Held proposals: how many wait for the owner, with their chips once each.
    await t.item({ needs: "sensitive" });
    await t.item({ needs: "check" });
    await t.item({ needs: "check" });
    expect(await t.digest("social", ["x"], NOW, [{ ...x, cap: 5 }])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: autopilot, 1 of 5 today, 1 queued; propose up to 1.",
        "- X: 3 wait for your owner (Sensitive, Check this).",
      ].join("\n"),
    );
  });

  it("says a paused autopilot holds proposals, and slice 1's limits apply", async () => {
    const t = await setup();
    const paused = { channel: "x" as const, cap: 2, sentToday: 0, queued: 0, paused: true };
    expect(await t.digest("social", ["x"], NOW, [paused])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: autopilot paused; proposals wait for your owner.",
        "- X: due, up to 3 today.",
      ].join("\n"),
    );
    for (let index = 0; index < 3; index += 1) await t.item({ needs: "paused" });
    expect(await t.digest("social", ["x"], NOW, [paused])).toBe(
      `${CMO_DIGEST_HEADING}:\n${CMO_NOTHING_DUE}`,
    );
    expect(await t.digest("social", ["x", "linkedin"], NOW, [paused])).toBe(
      [
        `${CMO_DIGEST_HEADING}:`,
        "- X: autopilot paused; proposals wait for your owner.",
        "- X: full, 3 wait for your owner; propose nothing.",
        "- LinkedIn: due, up to 1 today.",
      ].join("\n"),
    );
  });

  it("states articles under a mandate, counts only, within its length", async () => {
    const t = await setup();
    const cms = { channel: "cms" as const, cap: 1, sentToday: 0, queued: 0, paused: false };
    expect(await t.digest("content", ["articles"], NOW, [cms])).toBe(
      `${CMO_DIGEST_HEADING}:\n- Articles: autopilot, 0 of 1 today, 0 queued; propose up to 1.`,
    );
    await t.siteChanged(
      Array.from(
        { length: 12 },
        (_, index) => `- Changed: https://example.com/${"long-path-".repeat(20)}${index} (title)`,
      ),
    );
    await t.item({ kind: "article", channel: "cms", needs: "first_post" });
    const digest = await t.digest("content", ["articles", "ugc_video"], NOW, [
      { ...cms, queued: 1 },
    ]);
    expect(digest.length).toBeLessThanOrEqual(CMO_DIGEST_MAX_LENGTH);
    expect(CMO_DIGEST_MAX_LENGTH).toBe(1600);
    expect(digest).toContain("- Articles: autopilot full, 1 queued; propose nothing.");
    expect(digest).toContain("- Articles: 1 waits for your owner (First post).");
    expect(digest).not.toContain("Fictional");
  });
});
