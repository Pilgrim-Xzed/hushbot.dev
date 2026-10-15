import type { ChatPreview, Message, Run } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { describe, expect, it } from "vitest";
import { anyWorking, bellCount, bellTarget, isWorking, mostRecentBotId } from "./pet";

const bot = (id: string, createdAt: string) => ({ id, createdAt });

const message = (seq: number, createdAt: string): Message => ({
  id: `message-${seq}-${createdAt}`,
  seq,
  role: "bot",
  blocks: [{ kind: "text", text: "Sample reply." }],
  createdAt,
});

const run = (status: Run["status"], createdAt: string): Run => ({
  id: `run-${status}-${createdAt}`,
  status,
  createdAt,
});

const preview = (botId: string, overrides: Partial<ChatPreview> = {}): ChatPreview => ({
  botId,
  message: null,
  run: null,
  control: BOT_CONTROL,
  ...overrides,
});

const NEEDS_YOU: ChatPreview["control"] = { holder: "bot", request: { reason: "Sign in" } };

/** A reply that ended on a question for the owner (the intro's question when `intro`). */
const asking = (seq: number, createdAt: string, intro = false): Message => ({
  ...message(seq, createdAt),
  blocks: [
    { kind: "text", id: "t1", text: "Which first?", status: "done" },
    {
      kind: "question",
      id: intro ? "intro-question" : "q1",
      question: "Which first?",
      options: [{ label: "Notes" }],
    },
  ],
});

describe("mostRecentBotId", () => {
  it("picks the newest activity across messages, runs, and creation", () => {
    const bots = [
      bot("bot-a", "2026-01-01T00:00:00.000Z"),
      bot("bot-b", "2026-01-02T00:00:00.000Z"),
      bot("bot-c", "2026-01-03T00:00:00.000Z"),
    ];
    // Newest creation wins while nobody has talked.
    expect(
      mostRecentBotId(
        bots,
        bots.map((b) => preview(b.id)),
      ),
    ).toBe("bot-c");
    // A later message on an older bot outranks a newer bot's creation.
    expect(
      mostRecentBotId(bots, [
        preview("bot-a", { message: message(4, "2026-02-01T00:00:00.000Z") }),
        preview("bot-b"),
        preview("bot-c"),
      ]),
    ).toBe("bot-a");
    // A run started after every message counts as activity too.
    expect(
      mostRecentBotId(bots, [
        preview("bot-a", { message: message(4, "2026-02-01T00:00:00.000Z") }),
        preview("bot-b", { run: run("queued", "2026-02-02T00:00:00.000Z") }),
        preview("bot-c"),
      ]),
    ).toBe("bot-b");
  });

  it("skips previews whose bot is not loaded and has no answer without bots", () => {
    const bots = [bot("bot-a", "2026-01-01T00:00:00.000Z")];
    expect(
      mostRecentBotId(bots, [
        preview("bot-a"),
        preview("bot-unknown", { message: message(9, "2026-05-01T00:00:00.000Z") }),
      ]),
    ).toBe("bot-a");
    expect(mostRecentBotId([], [preview("bot-a")])).toBeUndefined();
    expect(mostRecentBotId(bots, [])).toBeUndefined();
  });
});

describe("working", () => {
  it("is a queued or running reply only", () => {
    expect(isWorking(undefined)).toBe(false);
    expect(isWorking(preview("bot-a"))).toBe(false);
    expect(isWorking(preview("bot-a", { run: run("queued", "2026-01-01T00:00:00.000Z") }))).toBe(
      true,
    );
    expect(isWorking(preview("bot-a", { run: run("running", "2026-01-01T00:00:00.000Z") }))).toBe(
      true,
    );
    for (const status of ["done", "failed", "cancelled"] as const) {
      expect(isWorking(preview("bot-a", { run: run(status, "2026-01-01T00:00:00.000Z") }))).toBe(
        false,
      );
    }
    expect(anyWorking([])).toBe(false);
    expect(
      anyWorking([
        preview("bot-a", { run: run("done", "2026-01-01T00:00:00.000Z") }),
        preview("bot-b", { run: run("running", "2026-01-01T00:00:00.000Z") }),
      ]),
    ).toBe(true);
  });
});

describe("bellCount", () => {
  it("adds unread messages across bots and one for each bot that needs you", () => {
    const previews = [
      preview("bot-a", { message: message(5, "2026-01-01T00:00:00.000Z") }),
      preview("bot-b", { message: message(3, "2026-01-02T00:00:00.000Z"), control: NEEDS_YOU }),
      preview("bot-c", { message: message(8, "2026-01-03T00:00:00.000Z") }),
    ];
    // bot-a: 2 unread; bot-b: read but needs you; bot-c: never seen here, so nothing.
    expect(bellCount(previews, { "bot-a": 3, "bot-b": 3 })).toBe(3);
    expect(bellCount(previews, { "bot-a": 5, "bot-b": 3 })).toBe(1);
    expect(bellCount([preview("bot-a")], {})).toBe(0);
  });

  it("counts a bot that stopped on a question, not one still working or a new bot's opener", () => {
    const done = run("done", "2026-01-01T00:00:00.000Z");
    const waiting = preview("bot-a", { message: asking(3, "2026-01-01T00:00:00.000Z"), run: done });
    expect(bellCount([waiting], { "bot-a": 3 })).toBe(1);
    const working = preview("bot-b", {
      message: asking(3, "2026-01-01T00:00:00.000Z"),
      run: run("running", "2026-01-01T00:00:00.000Z"),
    });
    expect(bellCount([working], { "bot-b": 3 })).toBe(0);
    const opener = preview("bot-c", {
      message: asking(3, "2026-01-01T00:00:00.000Z", true),
      run: done,
    });
    expect(bellCount([opener], { "bot-c": 3 })).toBe(0);
  });

  it("leaves out the owner's own messages past the seen mark", () => {
    const previews = [preview("bot-a", { message: message(5, "2026-01-01T00:00:00.000Z") })];
    // Seen to 1; the owner sent seq 4: replies 2, 3 and 5 are unread.
    expect(bellCount(previews, { "bot-a": 1 }, { "bot-a": [4] })).toBe(3);
    // Once the mark passes it, the own seq no longer matters.
    expect(bellCount(previews, { "bot-a": 4 }, { "bot-a": [4] })).toBe(1);
    // A seq not yet in the preview is not subtracted early.
    expect(bellCount(previews, { "bot-a": 1 }, { "bot-a": [6] })).toBe(4);
  });
});

describe("bellTarget", () => {
  it("leads to the first bot that needs you before any unread chat", () => {
    const previews = [
      preview("bot-a", { message: message(5, "2026-03-01T00:00:00.000Z") }),
      preview("bot-b", { control: NEEDS_YOU }),
      preview("bot-c", { control: NEEDS_YOU }),
    ];
    expect(bellTarget(previews, { "bot-a": 1 })).toBe("bot-b");
  });

  it("leads to a bot that stopped on a question before an unread chat", () => {
    const previews = [
      preview("bot-a", { message: message(5, "2026-03-01T00:00:00.000Z") }),
      preview("bot-b", {
        message: asking(3, "2026-01-01T00:00:00.000Z"),
        run: run("done", "2026-01-01T00:00:00.000Z"),
      }),
    ];
    expect(bellTarget(previews, { "bot-a": 1, "bot-b": 3 })).toBe("bot-b");
  });

  it("otherwise leads to the newest chat with unread messages", () => {
    const previews = [
      preview("bot-a", { message: message(5, "2026-03-01T00:00:00.000Z") }),
      preview("bot-b", { message: message(2, "2026-03-02T00:00:00.000Z") }),
      preview("bot-c", { message: message(9, "2026-03-03T00:00:00.000Z") }),
    ];
    // bot-c is newest but fully read.
    expect(bellTarget(previews, { "bot-a": 4, "bot-b": 1, "bot-c": 9 })).toBe("bot-b");
    expect(bellTarget(previews, { "bot-a": 5, "bot-b": 2, "bot-c": 9 })).toBeUndefined();
    expect(bellTarget([], {})).toBeUndefined();
    // Only the owner's own message is new: nothing to read there.
    expect(bellTarget(previews, { "bot-a": 5, "bot-b": 1, "bot-c": 9 }, { "bot-b": [2] })).toBe(
      undefined,
    );
  });
});
