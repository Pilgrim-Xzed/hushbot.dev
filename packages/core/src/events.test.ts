import type { BotEvent, LiveRun, StreamFrame } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import type { Bot } from "./domain.js";
import { createBotEvents, followAccountEvents, STREAM_QUEUE_CAPACITY } from "./events.js";
import { createLiveRuns } from "./live-runs.js";
import { createMemoryRepos } from "./memory.js";
import type { Repos } from "./repos.js";

const now = () => new Date("2026-01-02T03:04:05.000Z");

function bot(id: string, userId: string, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    userId,
    name: "Testbot",
    description: "",
    character: "hush",
    computerType: "confidential",
    createdAt: now(),
    ...extra,
  };
}

async function setup() {
  const repos: Repos = createMemoryRepos();
  await repos.bots.create(bot("bot-1", "user-1"));
  await repos.bots.create(bot("bot-2", "user-1", { parentBotId: "bot-1", task: "Draft it." }));
  await repos.bots.create(bot("bot-9", "user-9"));
  const events = createBotEvents(repos.events, repos.bots);
  const liveRuns = createLiveRuns();
  const started = (botId: string, runId: string) =>
    events.append(botId, (seq) => ({ type: "run.started", seq, runId }));
  return { repos, events, liveRuns, started };
}

/** Follows user-1's stream into `frames` until aborted; `until` ends it on its own. */
function follow(
  fixture: Awaited<ReturnType<typeof setup>>,
  cursors: Record<string, number>,
  options: {
    userId?: string;
    heartbeatMs?: number;
    until?: (frames: StreamFrame[]) => boolean;
  } = {},
) {
  const controller = new AbortController();
  const frames: StreamFrame[] = [];
  const done = (async () => {
    for await (const frame of followAccountEvents(
      fixture.events,
      fixture.liveRuns,
      fixture.repos,
      options.userId ?? "user-1",
      cursors,
      controller.signal,
      options.heartbeatMs ?? 60_000,
    )) {
      frames.push(frame);
      if (options.until?.(frames)) controller.abort();
    }
  })();
  return { frames, done, stop: () => controller.abort() };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const seqs = (frames: StreamFrame[], botId: string) =>
  frames.flatMap((frame) =>
    frame.kind === "event" && frame.botId === botId
      ? [`${frame.event.type}:${frame.event.seq}`]
      : [],
  );

describe("followAccountEvents", () => {
  it("opens with connected, replays each cursor, then tails every owned bot", async () => {
    const fixture = await setup();
    await fixture.started("bot-1", "r1");
    await fixture.started("bot-1", "r2");
    await fixture.started("bot-2", "r3");
    const stream = follow(fixture, { "bot-1": 1 }, { until: (frames) => frames.length >= 4 });
    await sleep(5);
    await fixture.started("bot-1", "r4");
    await fixture.started("bot-2", "r5");
    await stream.done;
    expect(stream.frames[0]).toEqual({ kind: "connected" });
    // bot-1 resumes after seq 1; bot-2 had no cursor, so only what happens next.
    expect(seqs(stream.frames, "bot-1")).toEqual(["run.started:2", "run.started:3"]);
    expect(seqs(stream.frames, "bot-2")).toEqual(["run.started:2"]);
  });

  it("never duplicates an event that lands during the replay", async () => {
    const fixture = await setup();
    await fixture.started("bot-1", "r1");
    // Slow the replay down so a live append races it.
    const listSince = fixture.events.listSince;
    fixture.events.listSince = async (botId, after) => {
      await sleep(10);
      return listSince(botId, after);
    };
    const stream = follow(fixture, { "bot-1": 0 }, { until: (frames) => frames.length >= 3 });
    await sleep(1);
    await fixture.started("bot-1", "r2");
    await stream.done;
    expect(seqs(stream.frames, "bot-1")).toEqual(["run.started:1", "run.started:2"]);
  });

  it("hands a new subscriber every running reply, then its live events", async () => {
    const fixture = await setup();
    const message = {
      id: "reply-1",
      seq: 2,
      role: "bot" as const,
      blocks: [{ kind: "text" as const, id: "t1", text: "So far", status: "streaming" as const }],
      runId: "r1",
      createdAt: now().toISOString(),
    };
    fixture.liveRuns.set("bot-1", { runId: "r1", message });
    fixture.liveRuns.set("bot-9", { runId: "r9", message: { ...message, id: "reply-9" } });
    const stream = follow(fixture, {}, { until: (frames) => frames.length >= 3 });
    await sleep(5);
    fixture.events.publishLive("bot-1", {
      type: "block.delta",
      runId: "r1",
      messageId: "reply-1",
      blockId: "t1",
      delta: " and more",
    });
    await stream.done;
    expect(stream.frames).toEqual([
      { kind: "connected" },
      { kind: "live", botId: "bot-1", event: { type: "run.live", runId: "r1", message } },
      {
        kind: "live",
        botId: "bot-1",
        event: {
          type: "block.delta",
          runId: "r1",
          messageId: "reply-1",
          blockId: "t1",
          delta: " and more",
        },
      },
    ]);
  });

  it("never re-sends a block frame the run.live snapshot already holds", async () => {
    const fixture = await setup();
    const message = {
      id: "reply-1",
      seq: 2,
      role: "bot" as const,
      blocks: [{ kind: "text" as const, id: "t1", text: "So far", status: "streaming" as const }],
      runId: "r1",
      createdAt: now().toISOString(),
    };
    const live: LiveRun = { runId: "r1", message };
    fixture.liveRuns.set("bot-1", live);
    const delta = (text: string) =>
      ({
        type: "block.delta",
        runId: "r1",
        messageId: "reply-1",
        blockId: "t1",
        delta: text,
      }) as const;
    // The replay stalls while the executor keeps streaming into the live reply.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listSince = fixture.events.listSince;
    fixture.events.listSince = async (botId, after) => {
      await gate;
      return listSince(botId, after);
    };
    const stream = follow(fixture, { "bot-1": 0 }, { until: (frames) => frames.length >= 4 });
    await sleep(1);
    const block = live.message.blocks[0];
    if (block?.kind === "text") block.text += " and more";
    fixture.events.publishLive("bot-1", delta(" and more"));
    fixture.events.publishLive("bot-1", {
      type: "run.retry",
      runId: "r1",
      attempt: 1,
      nextAt: now().toISOString(),
    });
    release();
    await sleep(5);
    fixture.events.publishLive("bot-1", delta(" and later"));
    await stream.done;
    // The snapshot carries the delta queued during the replay; only what came
    // after it follows. The retry notice is not in any snapshot, so it stays.
    expect(stream.frames).toEqual([
      { kind: "connected" },
      {
        kind: "live",
        botId: "bot-1",
        event: {
          type: "run.live",
          runId: "r1",
          message: { ...message, blocks: [{ ...message.blocks[0], text: "So far and more" }] },
        },
      },
      {
        kind: "live",
        botId: "bot-1",
        event: { type: "run.retry", runId: "r1", attempt: 1, nextAt: now().toISOString() },
      },
      { kind: "live", botId: "bot-1", event: delta(" and later") },
    ]);
  });

  it("drops stored rows of event types this version no longer knows", async () => {
    const fixture = await setup();
    await fixture.started("bot-1", "r1");
    // Rows an earlier version wrote: prose deltas and tool activity as events.
    const legacy = (event: Record<string, unknown>) =>
      fixture.repos.events.append("bot-1", (seq) => ({ ...event, seq }) as BotEvent);
    await legacy({ type: "progress", runId: "r1", delta: "half a reply" });
    await legacy({ type: "tool.called", runId: "r1", name: "shell", callId: "c1" });
    await legacy({ type: "heartbeat" });
    await fixture.events.append("bot-1", (seq) => ({ type: "run.completed", seq, runId: "r1" }));
    const stream = follow(fixture, { "bot-1": 0 }, { until: (frames) => frames.length >= 3 });
    await stream.done;
    expect(seqs(stream.frames, "bot-1")).toEqual(["run.started:1", "run.completed:5"]);
    expect(JSON.stringify(stream.frames)).not.toContain("half a reply");
  });

  it("never carries another account's bot, by cursor or by fan-out", async () => {
    const fixture = await setup();
    await fixture.started("bot-9", "r9");
    const stream = follow(
      fixture,
      { "bot-9": 0, "bot-1": 0 },
      { until: (frames) => frames.length >= 2 },
    );
    await sleep(5);
    await fixture.started("bot-9", "r10");
    fixture.events.publishLive("bot-9", {
      type: "run.retry",
      runId: "r10",
      attempt: 1,
      nextAt: now().toISOString(),
    });
    fixture.events.publishBot(bot("bot-9", "user-9"));
    await fixture.started("bot-1", "r1");
    await stream.done;
    expect(stream.frames).toEqual([
      { kind: "connected" },
      { kind: "event", botId: "bot-1", event: { type: "run.started", seq: 1, runId: "r1" } },
    ]);
  });

  it("announces bots created or changed, without their owner", async () => {
    const fixture = await setup();
    const stream = follow(fixture, {}, { until: (frames) => frames.length >= 2 });
    await sleep(5);
    fixture.events.publishBot(bot("bot-2", "user-1", { parentBotId: "bot-1", task: "Draft it." }));
    await stream.done;
    expect(stream.frames[1]).toEqual({
      kind: "bot",
      bot: {
        id: "bot-2",
        name: "Testbot",
        description: "",
        character: "hush",
        computerType: "confidential",
        parentBotId: "bot-1",
        task: "Draft it.",
        createdAt: now().toISOString(),
      },
    });
    expect(JSON.stringify(stream.frames)).not.toContain("user-1");
  });

  it("heartbeats after silence", async () => {
    const fixture = await setup();
    const stream = follow(fixture, {}, { heartbeatMs: 10, until: (frames) => frames.length >= 3 });
    await stream.done;
    expect(stream.frames).toEqual([
      { kind: "connected" },
      { kind: "heartbeat" },
      { kind: "heartbeat" },
    ]);
  });

  it("ends the stream of a subscriber that falls too far behind", async () => {
    const fixture = await setup();
    const stream = follow(fixture, {});
    await sleep(5);
    // The consumer never reads: every frame piles up until the queue is full.
    const delta = {
      type: "block.delta" as const,
      runId: "r1",
      messageId: "m",
      blockId: "b",
      delta: "x",
    };
    for (let i = 0; i <= STREAM_QUEUE_CAPACITY; i += 1) fixture.events.publishLive("bot-1", delta);
    await stream.done;
    expect(stream.frames.length).toBeLessThanOrEqual(STREAM_QUEUE_CAPACITY + 1);
    expect(stream.frames[0]).toEqual({ kind: "connected" });
    // Gone for good: nothing published later reaches it.
    const seen = stream.frames.length;
    fixture.events.publishLive("bot-1", delta);
    await sleep(1);
    expect(stream.frames).toHaveLength(seen);
  });

  it("ends when the signal aborts, tailing nothing more", async () => {
    const fixture = await setup();
    const stream = follow(fixture, {});
    await sleep(5);
    stream.stop();
    await stream.done;
    await fixture.started("bot-1", "r1");
    expect(stream.frames).toEqual([{ kind: "connected" }]);
  });
});

describe("createBotEvents", () => {
  it("drops a live event for a bot whose owner nobody has resolved yet, then learns it", async () => {
    const fixture = await setup();
    const frames: StreamFrame[] = [];
    fixture.events.subscribeAccount("user-1", (frame) => frames.push(frame));
    const retry = {
      type: "run.retry" as const,
      runId: "r1",
      attempt: 1,
      nextAt: now().toISOString(),
    };
    fixture.events.publishLive("bot-1", retry);
    expect(frames).toEqual([]);
    await sleep(1);
    fixture.events.publishLive("bot-1", retry);
    expect(frames).toEqual([{ kind: "live", botId: "bot-1", event: retry }]);
  });

  it("fans a durable event out per bot and per account, after it is stored", async () => {
    const fixture = await setup();
    const perBot: BotEvent[] = [];
    const frames: StreamFrame[] = [];
    fixture.events.subscribe("bot-1", (event) => perBot.push(event));
    const unsubscribe = fixture.events.subscribeAccount("user-1", (frame) => frames.push(frame));
    const event = await fixture.started("bot-1", "r1");
    expect(perBot).toEqual([event]);
    expect(frames).toEqual([{ kind: "event", botId: "bot-1", event }]);
    expect(await fixture.events.listSince("bot-1", 0)).toEqual([event]);
    unsubscribe();
    await fixture.started("bot-1", "r2");
    expect(frames).toHaveLength(1);
    expect(perBot).toHaveLength(2);
  });
});

describe("createLiveRuns", () => {
  it("keeps the executor's object and hands out copies", () => {
    const liveRuns = createLiveRuns();
    const live: LiveRun = {
      runId: "r1",
      message: {
        id: "m1",
        seq: 1,
        role: "bot",
        blocks: [{ kind: "text", id: "t", text: "a", status: "streaming" }],
        createdAt: now().toISOString(),
      },
    };
    expect(liveRuns.get("bot-1")).toBeNull();
    liveRuns.set("bot-1", live);
    const copy = liveRuns.get("bot-1");
    expect(copy).toEqual(live);
    expect(copy).not.toBe(live);
    live.message.blocks.push({
      kind: "tool",
      id: "x",
      name: "shell",
      callId: "c",
      status: "running",
    });
    expect(liveRuns.get("bot-1")?.message.blocks).toHaveLength(2);
    expect(copy?.message.blocks).toHaveLength(1);
    expect(liveRuns.listFor(["bot-9", "bot-1"])).toEqual([{ botId: "bot-1", live }]);
    liveRuns.delete("bot-1");
    expect(liveRuns.listFor(["bot-1"])).toEqual([]);
  });
});
