import type { Bot, ChatPreview, Message, Run } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildStory,
  loadStatusSeen,
  STORY_SNIPPET_MAX,
  saveStatusSeen,
  storySignature,
} from "./bot-status-story";

const BOT: Bot = {
  id: "story-bot",
  name: "Archive",
  description: "Keeps useful notes.",
  character: "lens",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const reply: Message = {
  id: "story-reply",
  seq: 7,
  role: "bot",
  blocks: [{ kind: "text", text: "The   report is\nready." }],
  runId: "run-1",
  createdAt: "2026-10-05T12:00:00.000Z",
};

const activeRun: Run = { id: "run-live", status: "running", createdAt: reply.createdAt };

const preview = (overrides: Partial<ChatPreview>): ChatPreview => ({
  botId: BOT.id,
  message: null,
  run: null,
  control: BOT_CONTROL,
  ...overrides,
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("buildStory", () => {
  it("derives only the mood without a preview", () => {
    expect(buildStory({ bot: BOT, quip: "Paper brain." })).toEqual([
      { id: "mood:Paper brain.", kind: "mood", quip: "Paper brain." },
    ]);
  });

  it("adds a working item for a queued or running run only", () => {
    for (const status of ["queued", "running"] as const) {
      const items = buildStory({
        bot: BOT,
        quip: "Q",
        preview: preview({ run: { ...activeRun, status } }),
      });
      expect(items.map((item) => item.id)).toEqual(["mood:Q", "run:run-live"]);
    }
    for (const status of ["done", "failed", "cancelled"] as const) {
      const items = buildStory({
        bot: BOT,
        quip: "Q",
        preview: preview({ run: { ...activeRun, status } }),
      });
      expect(items).toHaveLength(1);
    }
  });

  it("adds the bot's latest reply with its time, collapsing whitespace", () => {
    const items = buildStory({ bot: BOT, quip: "Q", preview: preview({ message: reply }) });
    expect(items).toEqual([
      { id: "mood:Q", kind: "mood", quip: "Q" },
      { id: "msg:7", kind: "reply", snippet: "The report is ready.", createdAt: reply.createdAt },
    ]);
  });

  it("holds active matching prose but preserves the prior completed reply during new work", () => {
    const matching = { ...reply, runId: activeRun.id };
    const active = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: matching, run: activeRun }),
    });
    expect(active.map((item) => item.kind)).toEqual(["mood", "working"]);
    const previous = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: reply, run: activeRun }),
    });
    expect(previous.map((item) => item.kind)).toEqual(["mood", "working", "reply"]);
    const settled = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: matching, run: { ...activeRun, status: "done" } }),
    });
    expect(settled.map((item) => item.kind)).toEqual(["mood", "reply"]);
  });

  it("skips the reply for user messages and for bot messages without text", () => {
    const user = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: { ...reply, role: "user" } }),
    });
    expect(user).toHaveLength(1);
    const stepsOnly = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({
        message: { ...reply, blocks: [{ kind: "steps", steps: [{ label: "Shell", count: 2 }] }] },
      }),
    });
    expect(stepsOnly).toHaveLength(1);
  });

  it("ignores a silent scheduled occurrence, sentence or not", () => {
    for (const blocks of [[], reply.blocks]) {
      const items = buildStory({
        bot: BOT,
        quip: "Q",
        preview: preview({ message: { ...reply, blocks, outcome: "nothing_due" } }),
      });
      expect(items).toHaveLength(1);
    }
  });

  it("tells a reply that only asks by its question", () => {
    const asking: Message = {
      ...reply,
      blocks: [
        {
          kind: "question",
          id: "story-question",
          question: "Where   should we\nstart?",
          options: [{ label: "Quick summary" }, { label: "Deep dive" }],
        },
      ],
    };
    expect(buildStory({ bot: BOT, quip: "Q", preview: preview({ message: asking }) })[1]).toEqual({
      id: "msg:7",
      kind: "reply",
      snippet: "Where should we start?",
      createdAt: reply.createdAt,
    });
  });

  it("clamps the reply snippet", () => {
    const items = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({
        message: { ...reply, blocks: [{ kind: "text", text: "a".repeat(500) }] },
      }),
    });
    expect(items[1]).toMatchObject({ kind: "reply", snippet: "a".repeat(STORY_SNIPPET_MAX) });
  });

  it("adds the computer item only when a running state is provided", () => {
    const running = buildStory({ bot: BOT, quip: "Q", computer: "running" });
    expect(running[1]).toEqual({ id: "computer:running", kind: "computer", botId: BOT.id });
    for (const state of ["unavailable", "off", "starting", "error"] as const) {
      expect(buildStory({ bot: BOT, quip: "Q", computer: state })).toHaveLength(1);
    }
    expect(buildStory({ bot: BOT, quip: "Q" })).toHaveLength(1);
  });

  it("orders a full story mood, working, reply, computer", () => {
    const items = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: reply, run: activeRun }),
      computer: "running",
    });
    expect(items.map((item) => item.kind)).toEqual(["mood", "working", "reply", "computer"]);
  });
});

describe("storySignature", () => {
  it("joins item ids stably", () => {
    const items = buildStory({
      bot: BOT,
      quip: "Q",
      preview: preview({ message: reply, run: activeRun }),
    });
    expect(storySignature(items)).toBe("mood:Q|run:run-live|msg:7");
    expect(storySignature(items)).toBe(storySignature([...items]));
    expect(storySignature([])).toBe("");
  });
});

describe("seen map storage", () => {
  it("round-trips bot ids and signatures", () => {
    expect(loadStatusSeen()).toEqual({});
    saveStatusSeen({ "bot-a": "mood:Q|msg:7", "bot-b": "" });
    expect(loadStatusSeen()).toEqual({ "bot-a": "mood:Q|msg:7", "bot-b": "" });
  });

  it("drops invalid entries and malformed payloads", () => {
    localStorage.setItem("hush-status-seen", JSON.stringify({ good: "mood:Q", bad: 5 }));
    expect(loadStatusSeen()).toEqual({ good: "mood:Q" });
    localStorage.setItem("hush-status-seen", JSON.stringify(["mood:Q"]));
    expect(loadStatusSeen()).toEqual({});
    localStorage.setItem("hush-status-seen", "not json");
    expect(loadStatusSeen()).toEqual({});
    localStorage.setItem("hush-status-seen", "null");
    expect(loadStatusSeen()).toEqual({});
  });

  it("survives blocked storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadStatusSeen()).toEqual({});
    expect(() => saveStatusSeen({ "bot-a": "mood:Q" })).not.toThrow();
  });
});
