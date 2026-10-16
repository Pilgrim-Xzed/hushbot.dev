import { createHash } from "node:crypto";
import { BROWSER_DAILY_TOTAL, PAGE_BODY_MAX_LENGTH } from "@hush/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AgentToolResult } from "./agent.js";
import type { BrowserActivityRun, BrowserActivityToolName } from "./browser-activity.js";
import {
  BROWSER_ACTIVITY_MAX,
  BROWSER_ACTIVITY_RETENTION_MS,
  browserActivityBlocks,
  browserActivityPageId,
  browserActivityToolDefs,
  browserCopyPageId,
  cadenceRefusal,
  executeBrowserActivityTool,
  isBrowserActivityToolName,
  unblockPlatform,
} from "./browser-activity.js";
import { cmoPageId, cmoStructurePages } from "./cmo-structure.js";
import type { Bot } from "./domain.js";
import { createBotLocks } from "./locks.js";
import { createMemoryRepos } from "./memory.js";

// All identities and copy are fictional test data.
const NOW = new Date("2026-10-15T12:00:00.000Z");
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
const RUN: BrowserActivityRun = { botId: BOT.id, userId: BOT.userId, runId: "run-a" };
const BEGIN = {
  platform: "x",
  action: "reply",
  targetUrl: "https://x.com/example/status/123",
  content: "A useful fictional reply.",
};

function output(result: AgentToolResult): string {
  return result.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}
function data(result: AgentToolResult) {
  expect(result.isError).not.toBe(true);
  return JSON.parse(output(result)) as {
    sendAllowed?: boolean;
    evidence?: string;
    entry: {
      id: string;
      attempt: number;
      status: string;
      targetHash: string;
      contentHash: string;
      target?: { url: string };
      checkpoint?: { pageId: string; revision: number };
    };
    entries: { id: string; status: string }[];
    total: number;
    nextOffset?: number;
  };
}
async function setup() {
  const repos = createMemoryRepos();
  let now = NOW;
  const deps = { repos, now: () => now, locks: createBotLocks() };
  await repos.bots.create(BOT);
  await repos.teams.create({
    id: "team-a",
    ownerId: BOT.userId,
    name: "Workspace",
    createdAt: NOW,
  });
  await repos.spaces.create({
    id: "space-a",
    teamId: "team-a",
    name: "Product",
    createdAt: NOW,
    updatedAt: NOW,
  });
  for (const page of cmoStructurePages({ teamId: "team-a", spaceId: "space-a", at: NOW }))
    await repos.pages.create(page);
  const call = (name: BrowserActivityToolName, input: unknown, run: BrowserActivityRun = RUN) =>
    executeBrowserActivityTool(deps, run, name, input);
  const page = () => repos.pages.findById("team-a", browserActivityPageId("space-a"));
  return {
    repos,
    deps,
    call,
    page,
    setNow: (value: Date) => {
      now = value;
    },
  };
}

async function confirm(
  context: Awaited<ReturnType<typeof setup>>,
  entry: { id: string; attempt: number },
) {
  return context.call("browser_activity_record", {
    id: entry.id,
    attempt: entry.attempt,
    status: "confirmed",
    observation: "visible",
    referenceUrl: "https://x.com/example/status/456",
  });
}

describe("browser activity journal", () => {
  it("exposes a separate observed-action workflow without inventing API receipts or authority", () => {
    expect(browserActivityToolDefs().map((tool) => tool.name)).toEqual([
      "browser_activity_list",
      "browser_activity_begin",
      "browser_activity_block",
      "browser_activity_record",
    ]);
    expect(browserActivityToolDefs()[1]?.description).toContain("does not authorize");
    expect(browserActivityToolDefs()[2]?.description).toContain("never attempt a human check");
    expect(browserActivityToolDefs()[3]?.description).toContain("not independently API verified");
    expect(isBrowserActivityToolName("browser_activity_record")).toBe(true);
    expect(isBrowserActivityToolName("toString")).toBe(false);
    expect(isBrowserActivityToolName("item_update")).toBe(false);
  });

  it("lists without creating a page and stores a reservation before allowing submission", async () => {
    const ctx = await setup();
    expect(data(await ctx.call("browser_activity_list", {})).entries).toEqual([]);
    expect(await ctx.page()).toBeNull();
    const begun = data(await ctx.call("browser_activity_begin", BEGIN));
    expect(begun.sendAllowed).toBe(true);
    expect(begun.entry).toMatchObject({ status: "reserved", attempt: 1 });
    const page = (await ctx.page())!;
    expect(page.parentId).toBe(cmoPageId("space-a", "social"));
    expect(page.revision).toBe(1);
    expect(page.body).not.toContain(BEGIN.content);
    expect(page.body).not.toContain("example");
    expect(page.body).not.toContain(BEGIN.targetUrl);
    expect(begun.entry.target?.url).toBe("https://x.com/i/status/123");
    expect(data(await ctx.call("browser_activity_list", {})).entries).toHaveLength(1);
  });

  it("only one concurrent duplicate reservation permits submission, including child sessions", async () => {
    const ctx = await setup();
    await ctx.repos.bots.create({ ...BOT, id: "child-a", parentBotId: BOT.id });
    const results = await Promise.all([
      ctx.call("browser_activity_begin", BEGIN),
      ctx.call("browser_activity_begin", BEGIN, { ...RUN, botId: "child-a", runId: "run-child" }),
      ctx.call("browser_activity_begin", BEGIN),
    ]);
    expect(results.map((result) => data(result).sendAllowed).filter(Boolean)).toHaveLength(1);
    expect(new Set(results.map((result) => data(result).entry.id)).size).toBe(1);
    expect(data(await ctx.call("browser_activity_list", {})).entries).toHaveLength(1);
  });

  it("canonicalizes equivalent X targets and whitespace/case before duplicate checks", async () => {
    const ctx = await setup();
    const first = data(await ctx.call("browser_activity_begin", BEGIN));
    const second = data(
      await ctx.call("browser_activity_begin", {
        ...BEGIN,
        targetUrl: "https://twitter.com/i/status/123/",
        content: "  A USEFUL\n fictional reply.  ",
      }),
    );
    expect(second.sendAllowed).toBe(false);
    expect(second.entry.id).toBe(first.entry.id);
    expect(
      data(
        await ctx.call("browser_activity_list", {
          platform: "x",
          targetUrl: "https://x.com/another/status/123",
        }),
      ).entries,
    ).toHaveLength(1);
    expect(
      data(
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          content: "A rewritten reply is still a duplicate response.",
        }),
      ).sendAllowed,
    ).toBe(false);
  });

  it("keeps the exact words of posts and replies on its own copy page, newest last", async () => {
    const ctx = await setup();
    const post = { ...BEGIN, action: "post", targetUrl: "https://x.com/home" };
    const first = data(await ctx.call("browser_activity_begin", post));
    expect(first.sendAllowed).toBe(true);
    const copyId = browserCopyPageId("space-a");
    expect(first.entry.checkpoint).toEqual({ pageId: copyId, revision: 1 });
    const copy = (await ctx.repos.pages.findById("team-a", copyId))!;
    expect(copy.title).toBe("Browser copy");
    expect(copy.parentId).toBe(cmoPageId("space-a", "social"));
    expect(copy.body).toContain(
      `### 2026-10-15 12:00 · x · post · compose · ref ${first.entry.id.slice(0, 12)} · reserved\n\nA useful fictional reply.`,
    );
    ctx.setNow(new Date(NOW.getTime() + 60_000));
    const reply = data(
      await ctx.call("browser_activity_begin", {
        ...BEGIN,
        content: "A second fictional reply, in a thread.",
      }),
    );
    expect(reply.entry.checkpoint).toEqual({ pageId: copyId, revision: 2 });
    const again = (await ctx.repos.pages.findById("team-a", copyId))!;
    expect(again.body.indexOf("A useful fictional reply.")).toBeLessThan(
      again.body.indexOf("A second fictional reply, in a thread."),
    );
    // The reply names the public place, never the author's handle in the target.
    expect(again.body).toContain(
      `· x · reply · https://x.com/i/status/123 · ref ${reply.entry.id.slice(0, 12)} · reserved\n\n`,
    );
    expect(again.body).not.toContain("x.com/example/status");
    // Recording marks the entry; the words stay as they were reserved.
    await ctx.call("browser_activity_record", {
      id: reply.entry.id,
      attempt: reply.entry.attempt,
      status: "failed",
      observation: "not_submitted",
    });
    const marked = (await ctx.repos.pages.findById("team-a", copyId))!;
    expect(marked.body).toContain(`ref ${reply.entry.id.slice(0, 12)} · not sent\n\n`);
    expect(marked.body).toContain(`ref ${first.entry.id.slice(0, 12)} · reserved\n\n`);
    await confirm(ctx, first.entry);
    expect((await ctx.repos.pages.findById("team-a", copyId))!.body).toContain(
      `ref ${first.entry.id.slice(0, 12)} · sent\n\n`,
    );
    // The journal itself still holds no words.
    expect((await ctx.page())!.body).not.toContain("fictional reply");
  });

  it("takes the model's own checkpoint page when it gives one, and refuses one that lacks the words", async () => {
    const ctx = await setup();
    const post = { ...BEGIN, action: "post", targetUrl: "https://x.com/home" };
    await ctx.repos.pages.create({
      id: "draft-a",
      teamId: "team-a",
      spaceId: "space-a",
      parentId: cmoPageId("space-a", "social"),
      title: "Launch draft",
      body: `Owner-authorized X post.\n\n${BEGIN.content}`,
      position: 0,
      revision: 2,
      updatedBy: "bot",
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(
      (await ctx.call("browser_activity_begin", { ...post, checkpointPageId: "missing" })).isError,
    ).toBe(true);
    const begun = data(
      await ctx.call("browser_activity_begin", { ...post, checkpointPageId: "draft-a" }),
    );
    expect(begun.sendAllowed).toBe(true);
    expect(begun.entry.checkpoint).toEqual({ pageId: "draft-a", revision: 2 });
    const restarted = data(
      await ctx.call("browser_activity_list", {}, { ...RUN, runId: "later-run" }),
    );
    expect(restarted.entries).toMatchObject([{ checkpoint: { pageId: "draft-a", revision: 2 } }]);
    expect((await ctx.page())!.body).not.toContain(BEGIN.content);
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...post,
          content: "Copy absent from checkpoint",
          checkpointPageId: "draft-a",
        })
      ).isError,
    ).toBe(true);
  });

  it("keeps different platforms and destinations independent", async () => {
    const ctx = await setup();
    const results = await Promise.all([
      ctx.call("browser_activity_begin", BEGIN),
      ctx.call("browser_activity_begin", {
        ...BEGIN,
        content: "A different fictional reply for a second conversation.",
        targetUrl: "https://x.com/example/status/987",
      }),
      ctx.call("browser_activity_begin", {
        ...BEGIN,
        platform: "threads",
        targetUrl: "https://www.threads.com/@example/post/ABC",
      }),
    ]);
    expect(results.every((result) => data(result).sendAllowed)).toBe(true);
    expect(
      data(await ctx.call("browser_activity_list", { platform: "threads" })).entries,
    ).toHaveLength(1);
    expect((await ctx.call("browser_activity_list", { targetUrl: BEGIN.targetUrl })).isError).toBe(
      true,
    );
  });

  it.each([
    ["linkedin", "https://www.linkedin.com/feed/update/urn:li:share:123"],
    ["reddit", "https://www.reddit.com/r/example/comments/abc123/example/def456"],
    ["threads", "https://www.threads.com/@example/post/ABC123"],
    ["instagram", "https://www.instagram.com/p/ABC123/"],
    ["discord", "https://discord.com/channels/123/456/789"],
    ["facebook", "https://www.facebook.com/example/posts/123"],
    ["tiktok", "https://www.tiktok.com/@example/video/123"],
    ["youtube", "https://youtu.be/abc123"],
  ])("supports %s browser references without storing profiles", async (platform, targetUrl) => {
    const ctx = await setup();
    const begun = data(await ctx.call("browser_activity_begin", { ...BEGIN, platform, targetUrl }));
    expect(begun.sendAllowed).toBe(true);
    const confirmed = data(
      await ctx.call("browser_activity_record", {
        id: begun.entry.id,
        attempt: 1,
        status: "confirmed",
        observation: "visible",
        referenceUrl: targetUrl,
      }),
    );
    expect(confirmed.entry.status).toBe("confirmed");
    expect((await ctx.page())?.body).not.toContain(BEGIN.content);
    expect((await ctx.page())?.body).not.toContain("@example");
  });

  it.each([
    "http://x.com/i/status/123",
    "https://x.com.evil.test/i/status/123",
    "https://notx.com/",
    "https://127.0.0.1/",
    "https://localhost/",
    "https://[::1]/",
    "https://fake:secret@x.com/",
    "https://x.com:8443/",
    "https://x.com/i/status/123?token=fake",
    "https://x.com/i/status/123#fragment",
    "https://x.com/messages/123",
    "https://x.com/settings",
    "https://x.com/login",
    "https://x.com/%0a123",
    "https://x.com\\@example.test/",
    "https://www.instagram.com/p/123/",
  ])("refuses unsafe or mismatched references: %s", async (targetUrl) => {
    const ctx = await setup();
    const result = await ctx.call("browser_activity_begin", { ...BEGIN, targetUrl });
    expect(result.isError).toBe(true);
    expect(output(result)).not.toContain(targetUrl);
    expect(await ctx.page()).toBeNull();
  });

  it("refuses a reservation outside the run's mandate, and none when it names no platform", async () => {
    const context = await setup();
    const scoped = { ...RUN, platforms: ["x", "threads"] };
    const refused = await context.call(
      "browser_activity_begin",
      { ...BEGIN, platform: "reddit", targetUrl: "https://www.reddit.com/comments/abc123" },
      scoped,
    );
    expect(refused.isError).toBe(true);
    expect(output(refused)).toContain("covers x, threads only; reddit is not selected");
    expect(await context.page()).toBeNull();
    expect(data(await context.call("browser_activity_begin", BEGIN, scoped)).sendAllowed).toBe(
      true,
    );
    const none = await context.call("browser_activity_begin", BEGIN, { ...RUN, platforms: [] });
    expect(none.isError).toBe(true);
    expect(output(none)).toContain("authorizes no browser publishing");
    // The list stays open to every run, mandate or not.
    expect(
      data(await context.call("browser_activity_list", {}, { ...RUN, platforms: [] })).total,
    ).toBe(1);
  });

  it("paces each platform by its caps, its gap between posts and the owner's quiet hours", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["reddit", "x", "discord"] };
    // Reddit allows three comments a day under the campaign; the fourth waits for tomorrow.
    for (const n of [1, 2, 3]) {
      const begun = data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "reddit",
            action: "comment",
            targetUrl: `https://www.reddit.com/r/sub${n}/comments/thread${n}/a_title/`,
            content: `A useful fictional answer ${n}. I work on Example.`,
          },
          run,
        ),
      );
      expect(begun.sendAllowed).toBe(true);
    }
    const fourth = data(
      await context.call(
        "browser_activity_begin",
        {
          platform: "reddit",
          action: "comment",
          targetUrl: "https://www.reddit.com/r/sub5/comments/thread5/a_title/",
          content: "A useful fictional answer 5.",
        },
        run,
      ),
    );
    expect(fourth.sendAllowed).toBe(false);
    expect(JSON.stringify(fourth)).toContain(
      "Reddit allows 3 replies a day under this campaign; 3 are already reserved or sent today",
    );
    // No follows on Reddit at all.
    const follow = data(
      await context.call(
        "browser_activity_begin",
        {
          platform: "reddit",
          action: "follow",
          targetUrl: "https://www.reddit.com/r/example",
          content: "Follow r/example",
        },
        run,
      ),
    );
    expect(follow.sendAllowed).toBe(false);
    expect(JSON.stringify(follow)).toContain("No follows on Reddit");
    // Tomorrow the day's count starts again.
    context.setNow(new Date(NOW.getTime() + 24 * 3_600_000));
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "reddit",
            action: "comment",
            targetUrl: "https://www.reddit.com/r/sub6/comments/thread6/a_title/",
            content: "A useful fictional answer 6.",
          },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
    // Two X posts need 180 minutes between them; replies meanwhile are fine.
    const campaign = cmoPageId("space-a", "campaign");
    for (const n of [1, 2]) {
      await context.repos.pages.create({
        id: `post-${n}`,
        teamId: "team-a",
        spaceId: "space-a",
        parentId: campaign,
        title: `Post ${n}`,
        body: `Fictional post number ${n}.`,
        position: n,
        revision: 1,
        updatedBy: "bot",
        createdAt: NOW,
        updatedAt: NOW,
      });
    }
    const post = (n: number) =>
      context.call(
        "browser_activity_begin",
        {
          platform: "x",
          action: "post",
          targetUrl: "https://x.com/compose/post",
          content: `Fictional post number ${n}.`,
          checkpointPageId: `post-${n}`,
        },
        run,
      );
    expect(data(await post(1)).sendAllowed).toBe(true);
    const tooSoon = data(await post(2));
    expect(tooSoon.sendAllowed).toBe(false);
    expect(JSON.stringify(tooSoon)).toContain("Wait 180 min before another X post");
    expect(data(await context.call("browser_activity_begin", BEGIN, run)).sendAllowed).toBe(true);
    context.setNow(new Date(NOW.getTime() + 24 * 3_600_000 + 181 * 60_000));
    expect(data(await post(2)).sendAllowed).toBe(true);
    // Quiet hours hold everything but moderation.
    const night = { ...run, quiet: { from: 21 * 60, to: 8 * 60 } };
    context.setNow(new Date("2026-10-17T23:30:00.000Z"));
    const hushed = data(
      await context.call(
        "browser_activity_begin",
        { ...BEGIN, content: "A late fictional reply.", targetUrl: "https://x.com/i/status/777" },
        night,
      ),
    );
    expect(hushed.sendAllowed).toBe(false);
    expect(JSON.stringify(hushed)).toContain("Quiet hours until 08:00");
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "discord",
            action: "moderation",
            targetUrl: "https://discord.com/channels/100000000000000001/100000000000000002",
            content: "Pin the welcome message",
          },
          night,
        ),
      ).sendAllowed,
    ).toBe(true);
    // Nothing above counted as a reservation.
    const page = await context.page();
    expect(page?.body).not.toContain("thread5");
    // An owner's own task in chat (no mandate) is journaled but not paced.
    for (const n of [7, 8, 9, 10, 11]) {
      expect(
        data(
          await context.call("browser_activity_begin", {
            platform: "reddit",
            action: "comment",
            targetUrl: `https://www.reddit.com/comments/owner${n}`,
            content: `A fictional answer the owner asked for, ${n}.`,
          }),
        ).sendAllowed,
      ).toBe(true);
    }
  });

  it("tells Discord channel replies apart by their words, and refuses a post that opens like last week's", async () => {
    const context = await setup();
    const channel = "https://discord.com/channels/100000000000000001/100000000000000002";
    const reply = (content: string) =>
      context.call("browser_activity_begin", {
        platform: "discord",
        action: "reply",
        targetUrl: channel,
        content,
      });
    expect(data(await reply("Welcome! The quickest start is the desktop app.")).sendAllowed).toBe(
      true,
    );
    expect(data(await reply("Yes, that setting lives under Bots' computer.")).sendAllowed).toBe(
      true,
    );
    // The same words again in the same channel are still one reply.
    expect(data(await reply("Welcome! The quickest start is the desktop app.")).sendAllowed).toBe(
      false,
    );
    // A message link is a conversation: one reply there, whatever the words.
    const message = `${channel}/100000000000000003`;
    expect(
      data(
        await context.call("browser_activity_begin", {
          platform: "discord",
          action: "reply",
          targetUrl: message,
          content: "First answer.",
        }),
      ).sendAllowed,
    ).toBe(true);
    expect(
      data(
        await context.call("browser_activity_begin", {
          platform: "discord",
          action: "reply",
          targetUrl: message,
          content: "Second answer.",
        }),
      ).sendAllowed,
    ).toBe(false);
    // Posts: the same opening eight words within a week is a template.
    const campaign = cmoPageId("space-a", "campaign");
    const checkpoint = async (id: string, body: string) =>
      context.repos.pages.create({
        id,
        teamId: "team-a",
        spaceId: "space-a",
        parentId: campaign,
        title: id,
        body,
        position: 0,
        revision: 1,
        updatedBy: "bot",
        createdAt: NOW,
        updatedAt: NOW,
      });
    await checkpoint(
      "p1",
      "Most plans fail on Monday morning, not in the planning. Pick three things.",
    );
    await checkpoint(
      "p2",
      "Most plans fail on Monday morning, not in the planning: keep it short.",
    );
    await checkpoint(
      "p3",
      "A calm week starts with saying no early. Write down what you will not do.",
    );
    const post = (id: string, content: string) =>
      context.call("browser_activity_begin", {
        platform: "x",
        action: "post",
        targetUrl: "https://x.com/compose/post",
        content,
        checkpointPageId: id,
      });
    expect(
      data(
        await post(
          "p1",
          "Most plans fail on Monday morning, not in the planning. Pick three things.",
        ),
      ).sendAllowed,
    ).toBe(true);
    const echoed = await post(
      "p2",
      "Most plans fail on Monday morning, not in the planning: keep it short.",
    );
    expect(echoed.isError).toBe(true);
    expect(output(echoed)).toContain("opens with the same words");
    expect(
      data(
        await post(
          "p3",
          "A calm week starts with saying no early. Write down what you will not do.",
        ),
      ).sendAllowed,
    ).toBe(true);
    // A week later the opening is free again.
    context.setNow(new Date(NOW.getTime() + 8 * 86_400_000));
    expect(
      data(
        await post("p2", "Most plans fail on Monday morning, not in the planning: keep it short."),
      ).sendAllowed,
    ).toBe(true);
  });

  it("keeps one community a day on Reddit, spaces messages in one Discord channel, and caps the day's writes", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["reddit", "discord", "x"] };
    const comment = (thread: string, sub = "startups") =>
      context.call(
        "browser_activity_begin",
        {
          platform: "reddit",
          action: "comment",
          targetUrl: `https://www.reddit.com/r/${sub}/comments/${thread}/some_title/`,
          content: `A useful fictional answer in ${thread}. I work on Example.`,
        },
        run,
      );
    expect(data(await comment("aaa111")).sendAllowed).toBe(true);
    const second = data(await comment("bbb222"));
    expect(second.sendAllowed).toBe(false);
    expect(JSON.stringify(second)).toContain("One community a day on Reddit");
    expect(data(await comment("ccc333", "SaaS")).sendAllowed).toBe(true);
    // Discord: twenty minutes between the bot's messages in one channel.
    const channel = "https://discord.com/channels/100000000000000001/100000000000000002";
    const say = (content: string, target = channel) =>
      context.call(
        "browser_activity_begin",
        { platform: "discord", action: "reply", targetUrl: target, content },
        run,
      );
    expect(data(await say("Welcome! Start with the desktop app.")).sendAllowed).toBe(true);
    const crowding = data(await say("Also, the docs cover the first run."));
    expect(crowding.sendAllowed).toBe(false);
    expect(JSON.stringify(crowding)).toContain(
      "Wait 20 min before another message in this Discord channel",
    );
    expect(
      data(await say("Answering here instead.", `${channel.slice(0, -1)}3/100000000000000009`))
        .sendAllowed,
    ).toBe(true);
    context.setNow(new Date(NOW.getTime() + 21 * 60_000));
    expect(data(await say("Twenty-one minutes later is fine.")).sendAllowed).toBe(true);
    // The same words to a second conversation on the platform are refused for a week;
    // rewritten natively for another platform they are not.
    const echo = await say(
      "Welcome! Start with the desktop app.",
      "https://discord.com/channels/100000000000000001/100000000000000004/100000000000000010",
    );
    expect(echo.isError).toBe(true);
    expect(output(echo)).toContain("already said this in another conversation");
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "x",
            action: "reply",
            targetUrl: "https://x.com/i/status/5551",
            content: "Welcome! Start with the desktop app.",
          },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
  });

  it("stops at the campaign's daily total across platforms, after the platform's own caps", () => {
    const hex = (n: number) => n.toString(16).padStart(64, "0");
    const spread = ["threads", "instagram", "discord", "linkedin", "facebook"] as const;
    const entries = Array.from({ length: BROWSER_DAILY_TOTAL }, (_, n) => ({
      id: hex(n + 1),
      platform: spread[n % spread.length]!,
      action: "reply" as const,
      contentHash: hex(1000 + n),
      targetHash: hex(2000 + n),
      runHash: hex(3000),
      status: "confirmed" as const,
      attempt: 1,
      createdAt: NOW.getTime() - 60_000,
      updatedAt: NOW.getTime() - 60_000,
    }));
    const run = { timeZone: "UTC" };
    expect(cadenceRefusal(entries, { platform: "x", action: "reply" }, NOW, run)).toContain(
      `The campaign's ${BROWSER_DAILY_TOTAL} posts and replies for today are used`,
    );
    // One short of the total, X's own caps decide; reactions never count toward it.
    expect(
      cadenceRefusal(entries.slice(1), { platform: "x", action: "reply" }, NOW, run),
    ).toBeNull();
    expect(cadenceRefusal(entries, { platform: "x", action: "reaction" }, NOW, run)).toBeNull();
    // Yesterday's writes are not today's.
    const yesterday = entries.map((entry) => ({
      ...entry,
      createdAt: entry.createdAt - 86_400_000,
    }));
    expect(cadenceRefusal(yesterday, { platform: "x", action: "reply" }, NOW, run)).toBeNull();
  });

  it("filters the list by action and by time", async () => {
    const context = await setup();
    const first = data(await context.call("browser_activity_begin", BEGIN));
    context.setNow(new Date(NOW.getTime() + 3_600_000));
    await context.call("browser_activity_begin", {
      ...BEGIN,
      action: "reaction",
      targetUrl: "https://x.com/i/status/8",
      content: "Like",
    });
    const replies = data(await context.call("browser_activity_list", { action: "reply" }));
    expect(replies.entries.map((entry) => entry.id)).toEqual([first.entry.id]);
    const recent = data(
      await context.call("browser_activity_list", {
        since: new Date(NOW.getTime() + 60_000).toISOString(),
      }),
    );
    expect(recent.total).toBe(1);
    expect(recent.entries[0]?.id).not.toBe(first.entry.id);
  });

  it("blocks a platform for the day, skips it, and lifts the block when the owner signs in", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["x", "threads"] };
    const blocked = JSON.parse(
      output(
        await context.call(
          "browser_activity_block",
          { platform: "threads", reason: "signed_out" },
          run,
        ),
      ),
    ) as { blocked: string; next: string };
    expect(blocked.blocked).toBe("threads signed out until 00:00");
    const held = data(
      await context.call(
        "browser_activity_begin",
        {
          platform: "threads",
          action: "reply",
          targetUrl: "https://www.threads.com/t/abc123",
          content: "A fictional Threads reply.",
        },
        run,
      ),
    );
    expect(held.sendAllowed).toBe(false);
    expect(JSON.stringify(held)).toContain("threads signed out until 00:00: skip it this run");
    // Other platforms are untouched, and the digest reader sees the block.
    expect(data(await context.call("browser_activity_begin", BEGIN, run)).sendAllowed).toBe(true);
    expect(await browserActivityBlocks(context.deps, BOT.id, context.deps.now())).toEqual([
      // NOW is 12:00 UTC: the block ends at the owner's next midnight, before tomorrow's runs.
      { platform: "threads", reason: "signed_out", until: NOW.getTime() + 12 * 3_600_000 },
    ]);
    // The owner's sign-in lifts it at once.
    expect(
      await unblockPlatform(context.deps, {
        userId: BOT.userId,
        botId: BOT.id,
        platform: "threads",
      }),
    ).toBe(true);
    expect(await browserActivityBlocks(context.deps, BOT.id, context.deps.now())).toEqual([]);
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "threads",
            action: "reply",
            targetUrl: "https://www.threads.com/t/abc123",
            content: "A fictional Threads reply.",
          },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
    // A human check lifts itself after a day.
    await context.call("browser_activity_block", { platform: "x", reason: "human_check" }, run);
    context.setNow(new Date(NOW.getTime() + 25 * 3_600_000));
    expect(await browserActivityBlocks(context.deps, BOT.id, context.deps.now())).toEqual([]);
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            ...BEGIN,
            targetUrl: "https://x.com/i/status/321",
            content: "Next day's fictional reply.",
          },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
    // Nothing to lift for another owner or an unknown block.
    expect(
      await unblockPlatform(context.deps, { userId: "someone-else", botId: BOT.id, platform: "x" }),
    ).toBe(false);
  });

  it("needs a Reddit address with its subreddit under a mandate, and keeps the subreddit rule on it", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["reddit"] };
    const canonical = await context.call(
      "browser_activity_begin",
      {
        platform: "reddit",
        action: "comment",
        targetUrl: "https://www.reddit.com/comments/aaa111",
        content: "A useful fictional answer. I work on Example.",
      },
      run,
    );
    expect(canonical.isError).toBe(true);
    expect(output(canonical)).toContain("full address with its subreddit");
    expect(await context.page()).toBeNull();
    // Without a mandate (the owner's own task) the short address is fine.
    expect(
      data(
        await context.call("browser_activity_begin", {
          platform: "reddit",
          action: "comment",
          targetUrl: "https://www.reddit.com/comments/aaa111",
          content: "A useful fictional answer. I work on Example.",
        }),
      ).sendAllowed,
    ).toBe(true);
  });

  it("answers two people in one Discord channel without the channel gap, and keeps legacy channel replies guarded", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["discord"] };
    const answer = (message: string, content: string) =>
      context.call(
        "browser_activity_begin",
        {
          platform: "discord",
          action: "reply",
          targetUrl: `https://discord.com/channels/100000000000000001/100000000000000002/${message}`,
          content,
        },
        run,
      );
    expect(
      data(await answer("100000000000000900", "The export is under Settings.")).sendAllowed,
    ).toBe(true);
    expect(data(await answer("100000000000000905", "Yes, Threads works too.")).sendAllowed).toBe(
      true,
    );
    // A channel-level reply journaled before the words told replies apart still holds.
    const legacy = await setup();
    const channel = "https://discord.com/channels/100000000000000001/100000000000000002";
    const page = await legacy.call("browser_activity_begin", {
      platform: "discord",
      action: "reply",
      targetUrl: channel,
      content: "Welcome! Start with the desktop app.",
    });
    const reserved = data(page).entry;
    const journalPage = (await legacy.page())!;
    const legacyId = createHash("sha256")
      .update(JSON.stringify(["discord", "reply", reserved.targetHash, null]))
      .digest("hex");
    await legacy.repos.pages.update(
      {
        ...journalPage,
        body: journalPage.body.replaceAll(reserved.id, legacyId),
        revision: journalPage.revision + 1,
      },
      journalPage.revision,
    );
    const resend = data(
      await legacy.call("browser_activity_begin", {
        platform: "discord",
        action: "reply",
        targetUrl: channel,
        content: "Welcome! Start with the desktop app.",
      }),
    );
    expect(resend.sendAllowed).toBe(false);
    expect(resend.entry.id).toBe(legacyId);
  });

  it("counts a retry when it goes out, so yesterday's failure does not hide today's posts", async () => {
    const context = await setup();
    const run = { ...RUN, timeZone: "UTC", platforms: ["x"] };
    const post = (content: string) =>
      context.call(
        "browser_activity_begin",
        { platform: "x", action: "post", targetUrl: "https://x.com/compose/post", content },
        run,
      );
    const failed = data(await post("A fictional launch note, first try."));
    await context.call(
      "browser_activity_record",
      { id: failed.entry.id, attempt: 1, status: "failed", observation: "not_submitted" },
      run,
    );
    context.setNow(new Date(NOW.getTime() + 22 * 3_600_000));
    const retried = data(
      await context.call(
        "browser_activity_begin",
        {
          platform: "x",
          action: "post",
          targetUrl: "https://x.com/compose/post",
          content: "A fictional launch note, first try.",
          retryFailed: true,
        },
        run,
      ),
    );
    expect(retried.sendAllowed).toBe(true);
    // The retry is today's post: the gap applies to the next one.
    const next = data(await post("A different fictional note for the same day."));
    expect(next.sendAllowed).toBe(false);
    expect(JSON.stringify(next)).toContain("Wait 180 min before another X post");
  });

  it("refuses private messaging and sign-in addresses on every platform as targets", async () => {
    const context = await setup();
    for (const [platform, targetUrl] of [
      ["linkedin", "https://www.linkedin.com/messaging/thread/2-abc/"],
      ["reddit", "https://www.reddit.com/message/inbox/"],
      ["x", "https://x.com/i/chat/123"],
      ["x", "https://x.com/i/flow/login"],
      ["discord", "https://discord.com/channels/@me/123"],
    ] as const) {
      const refused = await context.call("browser_activity_begin", {
        platform,
        action: "reply",
        targetUrl,
        content: "A fictional private reply.",
      });
      expect(refused.isError, targetUrl).toBe(true);
    }
    expect(await context.page()).toBeNull();
  });

  it("keeps handles off the copy page and leaves no words behind when the journal refuses", async () => {
    const context = await setup();
    const reply = data(
      await context.call("browser_activity_begin", {
        ...BEGIN,
        content:
          "@jane_doe yes, and thanks u/someone_else; ping <@123456> or mail me at team@example.com.",
      }),
    );
    const copyId = browserCopyPageId("space-a");
    const copy = (await context.repos.pages.findById("team-a", copyId))!;
    expect(copy.body).toContain(
      "@… yes, and thanks u/…; ping <@…> or mail me at team@example.com.",
    );
    expect(copy.body).not.toContain("jane_doe");
    expect(copy.body).not.toContain("someone_else");
    expect(reply.sendAllowed).toBe(true);
    // A journal full of unresolved work refuses, and the copy page keeps no words for it.
    for (let n = 1; n < BROWSER_ACTIVITY_MAX; n += 1) {
      const begun = await context.call("browser_activity_begin", {
        ...BEGIN,
        targetUrl: `https://x.com/i/status/${70000 + n}`,
        content: `A fictional reply number ${n}.`,
      });
      expect(begun.isError).not.toBe(true);
    }
    const before = (await context.repos.pages.findById("team-a", copyId))!;
    const refused = await context.call("browser_activity_begin", {
      ...BEGIN,
      targetUrl: "https://x.com/i/status/4040",
      content: "One fictional reply too many.",
    });
    expect(refused.isError).toBe(true);
    expect(output(refused)).toContain("full of unresolved actions");
    const after = (await context.repos.pages.findById("team-a", copyId))!;
    expect(after.revision).toBe(before.revision);
    expect(after.body).not.toContain("One fictional reply too many.");
  });

  it("lints the copy against the platform before reserving it", async () => {
    const context = await setup();
    const run = {
      ...RUN,
      lint: { neverSay: ["game-changer"], brand: { product: "Example", host: "example.test" } },
    };
    const long = await context.call(
      "browser_activity_begin",
      { ...BEGIN, content: "x".repeat(281) },
      run,
    );
    expect(long.isError).toBe(true);
    expect(output(long)).toContain("281 weighted characters; X allows 280 a post");
    const tags = await context.call(
      "browser_activity_begin",
      { ...BEGIN, content: "A fictional reply #one #two" },
      run,
    );
    expect(output(tags)).toContain("2 hashtags; keep to 1 on X");
    const phrase = await context.call(
      "browser_activity_begin",
      { ...BEGIN, content: "This is a game-changer for calm weeks." },
      run,
    );
    expect(output(phrase)).toContain('says "game-changer", listed under Never say');
    const plug = await context.call(
      "browser_activity_begin",
      {
        platform: "reddit",
        action: "comment",
        targetUrl: "https://www.reddit.com/comments/abc123",
        content: "Example does this well.",
      },
      run,
    );
    expect(output(plug)).toContain("names Example without saying you work on it");
    const human = await context.call(
      "browser_activity_begin",
      { ...BEGIN, content: "Honestly, I'm a real person and I use this daily." },
      run,
    );
    expect(output(human)).toContain("never claim to be a person");
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          {
            platform: "reddit",
            action: "comment",
            targetUrl: "https://www.reddit.com/comments/abc124",
            content: "Example does this well; I'm Example's bot, so take that with salt.",
          },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
    expect(await context.page()).not.toBeNull();
    // A reaction carries no copy to check.
    expect(
      data(
        await context.call(
          "browser_activity_begin",
          { ...BEGIN, action: "reaction", content: "Like" },
          run,
        ),
      ).sendAllowed,
    ).toBe(true);
  });

  it("refuses Discord private messages and unsupported platforms", async () => {
    const ctx = await setup();
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          platform: "discord",
          targetUrl: "https://discord.com/channels/@me/123",
        })
      ).isError,
    ).toBe(true);
    expect(
      (await ctx.call("browser_activity_begin", { ...BEGIN, platform: "email" })).isError,
    ).toBe(true);
  });

  it("requires evidence, records observed confirmation and permanently blocks that retained attempt", async () => {
    const ctx = await setup();
    const { entry } = data(await ctx.call("browser_activity_begin", BEGIN));
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "confirmed",
          observation: "unknown",
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "confirmed",
          observation: "visible",
          referenceUrl: "https://x.com/home",
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "confirmed",
          observation: "visible",
          referenceUrl: "https://www.reddit.com/comments/abc",
        })
      ).isError,
    ).toBe(true);
    const result = data(await confirm(ctx, entry));
    expect(result.evidence).toBe("browser_observed_not_api_verified");
    expect(result.entry.status).toBe("confirmed");
    const revision = (await ctx.page())!.revision;
    await confirm(ctx, entry);
    expect((await ctx.page())!.revision).toBe(revision);
    expect(
      data(await ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true })).sendAllowed,
    ).toBe(false);
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "failed",
          observation: "not_submitted",
        })
      ).isError,
    ).toBe(true);
  });

  it("holds uncertain submissions across runs and permits reconciliation without resubmission", async () => {
    const ctx = await setup();
    const { entry } = data(await ctx.call("browser_activity_begin", BEGIN));
    const uncertain = await ctx.call("browser_activity_record", {
      id: entry.id,
      attempt: 1,
      status: "uncertain",
      observation: "unknown",
    });
    expect(data(uncertain).entry.status).toBe("uncertain");
    const replay = data(
      await ctx.call(
        "browser_activity_begin",
        { ...BEGIN, retryFailed: true },
        { ...RUN, runId: "later-run" },
      ),
    );
    expect(replay.sendAllowed).toBe(false);
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "failed",
          observation: "not_submitted",
        })
      ).isError,
    ).toBe(true);
    expect(data(await confirm(ctx, entry)).entry.status).toBe("confirmed");
  });

  it("requires destination inspection when a reservation survives the original run", async () => {
    const ctx = await setup();
    const { entry } = data(await ctx.call("browser_activity_begin", BEGIN));
    const later = { ...RUN, runId: "after-crash" };
    const unsafe = await ctx.call(
      "browser_activity_record",
      { id: entry.id, attempt: 1, status: "failed", observation: "not_submitted" },
      later,
    );
    expect(unsafe.isError).toBe(true);
    expect(
      data(await ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true }, later))
        .sendAllowed,
    ).toBe(false);
    expect(
      data(
        await ctx.call(
          "browser_activity_record",
          {
            id: entry.id,
            attempt: 1,
            status: "failed",
            observation: "not_found",
            referenceUrl: BEGIN.targetUrl,
          },
          later,
        ),
      ).entry.status,
    ).toBe("failed");
    expect(
      data(await ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true }, later))
        .sendAllowed,
    ).toBe(true);
    expect(
      (
        await ctx.call(
          "browser_activity_record",
          { id: entry.id, attempt: 2, status: "failed", observation: "not_submitted" },
          RUN,
        )
      ).isError,
    ).toBe(true);
  });

  it("lists unresolved work first and paginates without hiding old reservations", async () => {
    const ctx = await setup();
    const pending = data(await ctx.call("browser_activity_begin", BEGIN));
    for (let index = 0; index < 20; index += 1) {
      ctx.setNow(new Date(NOW.getTime() + (index + 1) * 1000));
      const { entry } = data(
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          content: `A useful fictional reply, number ${index}.`,
          targetUrl: `https://x.com/i/status/${index + 1000}`,
        }),
      );
      await confirm(ctx, entry);
    }
    const first = data(await ctx.call("browser_activity_list", {}));
    expect(first.entries[0]?.id).toBe(pending.entry.id);
    expect(first.nextOffset).toBe(15);
    const second = data(await ctx.call("browser_activity_list", { offset: first.nextOffset }));
    expect(new Set([...first.entries, ...second.entries].map((entry) => entry.id)).size).toBe(21);
    expect(data(await ctx.call("browser_activity_list", { status: "reserved" })).entries).toEqual([
      expect.objectContaining({ id: pending.entry.id }),
    ]);
  });

  it("retries only an explicit known failure and rejects stale attempt completion", async () => {
    const ctx = await setup();
    const { entry } = data(await ctx.call("browser_activity_begin", BEGIN));
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "failed",
          observation: "unknown",
        })
      ).isError,
    ).toBe(true);
    await ctx.call("browser_activity_record", {
      id: entry.id,
      attempt: 1,
      status: "failed",
      observation: "not_submitted",
    });
    expect(data(await ctx.call("browser_activity_begin", BEGIN)).sendAllowed).toBe(false);
    const results = await Promise.all([
      ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true }),
      ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true }),
    ]);
    expect(results.map((result) => data(result).sendAllowed).filter(Boolean)).toHaveLength(1);
    const retried = data(results[0]!);
    expect(retried.entry.attempt).toBe(2);
    expect((await confirm(ctx, entry)).isError).toBe(true);
    expect(data(await confirm(ctx, retried.entry)).entry.status).toBe("confirmed");
  });

  it("reconciles an uncertain action as absent only with an inspected platform reference", async () => {
    const ctx = await setup();
    const { entry } = data(await ctx.call("browser_activity_begin", BEGIN));
    await ctx.call("browser_activity_record", {
      id: entry.id,
      attempt: 1,
      status: "uncertain",
      observation: "unknown",
    });
    expect(
      (
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "failed",
          observation: "not_found",
        })
      ).isError,
    ).toBe(true);
    expect(
      data(
        await ctx.call("browser_activity_record", {
          id: entry.id,
          attempt: 1,
          status: "failed",
          observation: "not_found",
          referenceUrl: BEGIN.targetUrl,
        }),
      ).entry.status,
    ).toBe("failed");
    expect(
      data(await ctx.call("browser_activity_begin", { ...BEGIN, retryFailed: true })).sendAllowed,
    ).toBe(true);
  });

  it("never touches another owner's bot, parent or space", async () => {
    const ctx = await setup();
    expect(
      (await ctx.call("browser_activity_begin", BEGIN, { ...RUN, userId: "other-owner" })).isError,
    ).toBe(true);
    await ctx.repos.bots.create({
      ...BOT,
      id: "child-a",
      userId: "other-owner",
      parentBotId: BOT.id,
    });
    expect(
      (
        await ctx.call("browser_activity_begin", BEGIN, {
          ...RUN,
          botId: "child-a",
          userId: "other-owner",
        })
      ).isError,
    ).toBe(true);
    await ctx.repos.bots.create({ ...BOT, templateSpaceId: "unowned-space" });
    expect((await ctx.call("browser_activity_begin", BEGIN)).isError).toBe(true);
    expect(await ctx.page()).toBeNull();
  });

  it("refuses moved or corrupt journal pages without overwriting owner edits", async () => {
    const ctx = await setup();
    await ctx.call("browser_activity_begin", BEGIN);
    const page = (await ctx.page())!;
    const edited = { ...page, body: "Owner notes must remain.", revision: page.revision + 1 };
    await ctx.repos.pages.update(edited, page.revision);
    expect(
      (await ctx.call("browser_activity_begin", { ...BEGIN, content: "Other copy" })).isError,
    ).toBe(true);
    expect((await ctx.page())!.body).toBe(edited.body);
    await ctx.repos.pages.update(
      { ...page, parentId: cmoPageId("space-a", "campaign"), revision: edited.revision + 1 },
      edited.revision,
    );
    expect((await ctx.call("browser_activity_list", {})).isError).toBe(true);
  });

  it("does not permit sending after CAS conflicts or ambiguous persistence failure", async () => {
    const ctx = await setup();
    await ctx.call("browser_activity_begin", BEGIN);
    const update = vi.spyOn(ctx.repos.pages, "update").mockResolvedValueOnce(false);
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/987",
        })
      ).isError,
    ).toBe(true);
    update.mockRestore();
    const createCtx = await setup();
    const realCreate = createCtx.repos.pages.create;
    // The journal page's own create is the ambiguous one: it may have landed.
    vi.spyOn(createCtx.repos.pages, "create").mockImplementation(async (page) => {
      await realCreate(page);
      if (page.id === browserActivityPageId("space-a")) throw new Error("private provider content");
    });
    const result = await createCtx.call("browser_activity_begin", BEGIN);
    expect(result.isError).toBe(true);
    expect(output(result)).not.toContain("private provider content");
    expect(data(await createCtx.call("browser_activity_begin", BEGIN)).sendAllowed).toBe(false);
  });

  it("rolls completed history when full while preserving every unresolved action", async () => {
    const ctx = await setup();
    const first = data(await ctx.call("browser_activity_begin", BEGIN));
    await confirm(ctx, first.entry);
    for (let index = 1; index < BROWSER_ACTIVITY_MAX; index += 1) {
      expect(
        data(
          await ctx.call("browser_activity_begin", {
            ...BEGIN,
            targetUrl: `https://x.com/i/status/${1000 + index}`,
            content: `Fictional action ${index}`,
          }),
        ).sendAllowed,
      ).toBe(true);
    }
    expect((await ctx.page())!.body.length).toBeLessThan(PAGE_BODY_MAX_LENGTH);
    expect(
      data(
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/999",
          content: "Roll completed history",
        }),
      ).sendAllowed,
    ).toBe(true);
    expect(
      data(await ctx.call("browser_activity_list", { status: "confirmed" })).entries,
    ).toHaveLength(0);
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/888",
          content: "All unresolved now",
        })
      ).isError,
    ).toBe(true);
    ctx.setNow(new Date(NOW.getTime() + BROWSER_ACTIVITY_RETENTION_MS + 1));
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/888",
          content: "After retention",
        })
      ).isError,
    ).toBe(true);
    expect(data(await ctx.call("browser_activity_list", {})).total).toBe(BROWSER_ACTIVITY_MAX);
    expect(
      data(
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/1001",
          content: "Fictional action 1",
        }),
      ).sendAllowed,
    ).toBe(false);
    expect(
      (
        await ctx.call("browser_activity_begin", {
          ...BEGIN,
          targetUrl: "https://x.com/i/status/888",
          content: "Still full of unresolved actions",
        })
      ).isError,
    ).toBe(true);
  });

  it("ages out completed history after its advertised maximum horizon", async () => {
    const ctx = await setup();
    const first = data(await ctx.call("browser_activity_begin", BEGIN));
    await confirm(ctx, first.entry);
    ctx.setNow(new Date(NOW.getTime() + BROWSER_ACTIVITY_RETENTION_MS + 1));
    await ctx.call("browser_activity_begin", { ...BEGIN, targetUrl: "https://x.com/i/status/987" });
    expect(
      data(await ctx.call("browser_activity_list", { status: "confirmed" })).entries,
    ).toHaveLength(0);
  });
});
