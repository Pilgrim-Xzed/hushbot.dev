import type { CmoBrowserChannel } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { AgentToolResult } from "./agent.js";
import { browserActivityPageId, executeBrowserActivityTool } from "./browser-activity.js";
import { cmoPageId, cmoStructurePages } from "./cmo-structure.js";
import type { Bot } from "./domain.js";
import { GROWTH_DIGEST_MAX_LENGTH, growthDigest } from "./growth-digest.js";
import { replaceSection } from "./jobs/page-sections.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";

// All identities, links and copy are fictional test data.
const NOW = new Date("2026-10-15T12:00:00.000Z");
const HOUR = 3_600_000;
const BOT: Bot = {
  id: "bot-a",
  userId: "owner-a",
  name: "CMO",
  description: "",
  character: "hush",
  templateId: "cmo",
  templateSetup: "ready",
  templateSpaceId: "space-a",
  createdAt: NOW,
};
const RUN = { botId: BOT.id, userId: BOT.userId, runId: "run-a" };

function text(result: AgentToolResult): string {
  return result.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

async function setup() {
  const repos = createMemoryRepos();
  let now = NOW;
  const deps = { repos, now: () => now, locks: createBotLocks() };
  await repos.bots.create(BOT);
  await repos.teams.create({ id: "team-a", ownerId: BOT.userId, name: "W", createdAt: NOW });
  await repos.spaces.create({
    id: "space-a",
    teamId: "team-a",
    name: "Product",
    createdAt: NOW,
    updatedAt: NOW,
  });
  for (const page of cmoStructurePages({ teamId: "team-a", spaceId: "space-a", at: NOW }))
    await repos.pages.create(page);
  const at = (hoursAgo: number) => {
    now = new Date(NOW.getTime() - hoursAgo * HOUR);
  };
  const begin = async (input: Record<string, unknown>) => {
    const result = await executeBrowserActivityTool(deps, RUN, "browser_activity_begin", input);
    if (result.isError) throw new Error(`begin refused: ${text(result)}`);
    const parsed = JSON.parse(text(result)) as {
      sendAllowed: boolean;
      entry: { id: string; attempt: number };
    };
    expect(parsed.sendAllowed).toBe(true);
    return parsed.entry;
  };
  const confirm = async (entry: { id: string; attempt: number }, referenceUrl: string) => {
    const result = await executeBrowserActivityTool(deps, RUN, "browser_activity_record", {
      id: entry.id,
      attempt: entry.attempt,
      status: "confirmed",
      observation: "visible",
      referenceUrl,
    });
    if (result.isError) throw new Error(`record refused: ${text(result)}`);
  };
  const setSection = async (
    role: "campaign" | "social" | "communities",
    heading: string,
    lines: string[],
  ) => {
    const page = (await repos.pages.findById("team-a", cmoPageId("space-a", role)))!;
    const body = replaceSection(page.body, heading, lines);
    await repos.pages.update({ ...page, body, revision: page.revision + 1 }, page.revision);
  };
  const digest = (platforms: CmoBrowserChannel[], sinceHoursAgo = 24) =>
    growthDigest(deps, {
      bot: BOT,
      platforms,
      since: new Date(NOW.getTime() - sinceHoursAgo * HOUR),
      now: NOW,
      timeZone: "UTC",
    });
  return { repos, deps, at, begin, confirm, setSection, digest, reset: () => at(0) };
}

describe("growth digest", () => {
  it("says nothing happened on a fresh Space, names the page ids and asks for a checkpoint", async () => {
    const context = await setup();
    const digest = await context.digest(["x", "threads"]);
    expect(digest.startsWith("Since your last run:\n")).toBe(true);
    expect(digest).toContain("- x: nothing since the last run.");
    expect(digest).toContain("- threads: nothing since the last run.");
    expect(digest).toContain(
      `- Pages: Campaign ${cmoPageId("space-a", "campaign")} · Voice ${cmoPageId("space-a", "voice")} · Social ${cmoPageId("space-a", "social")} · Communities ${cmoPageId("space-a", "communities")} · Results ${cmoPageId("space-a", "results")}`,
    );
    expect(digest).toContain("- Checkpoint: none yet; write one under Campaign ## Checkpoint");
    expect(digest).not.toContain("- Next:");
    expect(digest).not.toContain("- Watch:");
    expect(digest).not.toContain("Reconcile first");
    expect(digest).not.toContain("Follow up");
    expect(digest).not.toContain("Journal:");
  });

  it("counts each platform since the last run and today, and lists what to reconcile and follow up", async () => {
    const context = await setup();
    // Yesterday, before this slot's last occurrence: a confirmed X reply, still worth a follow-up.
    context.at(30);
    const reply = await context.begin({
      platform: "x",
      action: "reply",
      targetUrl: "https://x.com/i/status/1",
      content: "A fictional reply.",
    });
    await context.confirm(reply, "https://x.com/i/status/1");
    // Three hours ago: an original X post, with its checkpoint page, confirmed.
    context.at(3);
    const campaign = cmoPageId("space-a", "campaign");
    await context.repos.pages.create({
      id: "checkpoint-1",
      teamId: "team-a",
      spaceId: "space-a",
      parentId: campaign,
      title: "Post · launch",
      body: "A fictional launch post.",
      position: 0,
      revision: 1,
      updatedBy: "bot",
      createdAt: context.deps.now(),
      updatedAt: context.deps.now(),
    });
    const post = await context.begin({
      platform: "x",
      action: "post",
      targetUrl: "https://x.com/compose/post",
      content: "A fictional launch post.",
      checkpointPageId: "checkpoint-1",
    });
    await context.confirm(post, "https://x.com/i/status/2");
    // An hour ago: a Threads reply reserved and never recorded, and a Reddit one outside the scope.
    context.at(1);
    await context.begin({
      platform: "threads",
      action: "reply",
      targetUrl: "https://www.threads.com/t/abc123",
      content: "A fictional Threads reply.",
    });
    await context.begin({
      platform: "reddit",
      action: "comment",
      targetUrl: "https://www.reddit.com/comments/zzz999",
      content: "A fictional Reddit comment.",
    });
    context.reset();
    await context.setSection("campaign", "## Checkpoint", [
      "Posted the launch thread; answer its comments next.",
    ]);
    await context.setSection("social", "## Next actions", ["Reply in the Threads launch thread."]);

    const digest = await context.digest(["x", "threads"]);
    // X's gap is 90 min and its post was 3 h ago, so no pacing note; today's line carries the caps.
    expect(digest).toContain("- x: since the last run 1 post; today 1/2 posts · 0/8 replies.");
    expect(digest).toContain(
      "- threads: since the last run 1 reply (1 unresolved); today 0/2 posts · 1/8 replies (1 unresolved).",
    );
    // The kit's own purpose line under ## Next is not state.
    expect(digest).not.toContain("- Next: Threads, comments and conversations to revisit");
    expect(digest).not.toContain("- reddit:");
    expect(digest).toContain("- Reconcile first: ");
    expect(digest).toContain("threads reply https://www.threads.com/t/abc123 (reserved 1 h ago)");
    expect(digest).toContain(
      "reddit comment https://www.reddit.com/comments/zzz999 (reserved 1 h ago)",
    );
    expect(digest).toContain(
      "- Follow up: x post https://x.com/i/status/2 (3 h ago) · x reply https://x.com/i/status/1 (30 h ago)",
    );
    expect(digest).toContain("- Checkpoint: Posted the launch thread; answer its comments next.");
    expect(digest).toContain("- Next actions: Reply in the Threads launch thread.");
    expect(digest).not.toContain("A fictional");
    expect(digest.length).toBeLessThanOrEqual(GROWTH_DIGEST_MAX_LENGTH);
  });

  it("carries the campaign's own state: Next, a dated Blocked line, the Watchlist and the Discord scope", async () => {
    const context = await setup();
    await context.setSection("campaign", "## Next", [
      "x https://x.com/i/status/5 · two questions in the replies",
      "threads https://www.threads.com/t/zzz · ask what they tried",
    ]);
    await context.setSection("campaign", "## Blocked", [
      "instagram · human check · 2026-10-15",
      "reddit · signed out · 2026-09-01",
    ]);
    await context.setSection("communities", "## Watchlist", [
      "r/startups · no self-promotion · read 2026-10-14",
      'search "replying to customers at night" (x, threads)',
    ]);
    await context.setSection("communities", "## Discord", [
      "server https://discord.com/channels/100000000000000001 · post in #help #general · announcements #announcements · moderation: none",
    ]);
    await executeBrowserActivityTool(
      context.deps,
      { ...RUN, timeZone: "UTC", platforms: ["x", "threads", "instagram", "discord"] },
      "browser_activity_block",
      { platform: "threads", reason: "signed_out" },
    );
    const digest = await context.digest(["x", "threads", "instagram", "discord"]);
    expect(digest).toContain(
      "- Blocked (skip today): threads signed out until 00:00 · instagram · human check · 2026-10-15",
    );
    expect(digest).not.toContain("reddit · signed out");
    expect(digest).toContain(
      "- Next: x https://x.com/i/status/5 · two questions in the replies · threads https://www.threads.com/t/zzz · ask what they tried",
    );
    expect(digest).toContain("- Watch: r/startups · no self-promotion · read 2026-10-14 · search");
    expect(digest).toContain(
      "- Discord: server https://discord.com/channels/100000000000000001 · post in #help",
    );
    // Without Discord among the platforms, its scope stays out.
    expect(await context.digest(["x"])).not.toContain("- Discord:");
    expect(digest.length).toBeLessThanOrEqual(GROWTH_DIGEST_MAX_LENGTH);
  });

  it("says the journal is unreadable instead of counting, so the run inspects first", async () => {
    const context = await setup();
    context.at(2);
    await context.begin({
      platform: "x",
      action: "reply",
      targetUrl: "https://x.com/i/status/7",
      content: "A fictional reply.",
    });
    context.reset();
    const page = (await context.repos.pages.findById("team-a", browserActivityPageId("space-a")))!;
    await context.repos.pages.update(
      { ...page, body: "edited by hand", revision: page.revision + 1 },
      page.revision,
    );
    const digest = await context.digest(["x"]);
    expect(digest).toContain("- Journal: unreadable or missing. Call browser_activity_list");
    expect(digest).toContain("- x: nothing since the last run.");
  });

  it("keeps the platform lines and page ids within the length budget, dropping extras", async () => {
    const context = await setup();
    await context.setSection("campaign", "## Checkpoint", ["long ".repeat(400).trim()]);
    await context.setSection("social", "## Next actions", ["more ".repeat(400).trim()]);
    const digest = await context.digest(["x", "threads", "reddit"]);
    expect(digest.length).toBeLessThanOrEqual(GROWTH_DIGEST_MAX_LENGTH);
    expect(digest).toContain("- reddit: nothing since the last run.");
    expect(digest).toContain("- Pages: Campaign ");
    expect(digest).toContain("- Checkpoint: long long");
    expect(digest).toContain("…");
  });
});
