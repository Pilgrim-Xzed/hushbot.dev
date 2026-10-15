import type { Bot, ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { expect, test } from "vitest";
import type { BotChat } from "../workspace-store";
import { emptyBotChat } from "../workspace-store";
import { derivePreviews, previewOf, seedPreviews } from "./previews";

const bot = (id: string): Bot => ({
  id,
  name: id,
  description: "",
  character: "hush",
  createdAt: "2026-01-01T00:00:00.000Z",
});

const message = (id: string, seq: number): Message => ({
  id,
  seq,
  role: "user",
  blocks: [{ kind: "text", text: id }],
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** A scheduled occurrence that had nothing to say: its instruction and its reply. */
const silence = (seq: number): Message[] => [
  { ...message(`quiet-${seq}`, seq), scheduleId: "daily", outcome: "nothing_due" },
  { ...message(`quiet-${seq + 1}`, seq + 1), role: "bot", blocks: [], outcome: "nothing_due" },
];

const preview = (botId: string, seq?: number): ChatPreview => ({
  botId,
  message: seq === undefined ? null : message(`m-${seq}`, seq),
  run: null,
  control: BOT_CONTROL,
});

const chat = (overrides: Partial<BotChat>): BotChat => ({ ...emptyBotChat(), ...overrides });

test("seeding keys the answer by bot", () => {
  expect(seedPreviews([preview("a", 2), preview("b")])).toEqual({
    a: preview("a", 2),
    b: preview("b"),
  });
});

test("an unknown or empty, unloaded chat has no preview of its own", () => {
  expect(previewOf("a", undefined)).toBeNull();
  expect(previewOf("a", chat({}))).toBeNull();
});

test("a loaded chat previews even when empty, with its last message, run and control", () => {
  expect(previewOf("a", chat({ loaded: true }))).toEqual({
    botId: "a",
    message: null,
    run: null,
    control: BOT_CONTROL,
  });
  const run = { id: "run-1", status: "running" as const, createdAt: "2026-01-01T00:00:00.000Z" };
  const control = { holder: "owner" as const, request: null };
  const derived = previewOf(
    "a",
    chat({ loaded: true, messages: [message("m1", 1), message("m2", 2)], run, control }),
  );
  expect(derived?.message?.id).toBe("m2");
  expect(derived?.seq).toBe(2);
  expect(derived?.run).toBe(run);
  expect(derived?.control).toBe(control);
});

test("a silent occurrence is passed over for the message, yet counts in the latest seq", () => {
  const loaded = previewOf(
    "a",
    chat({ loaded: true, messages: [message("m1", 1), message("m2", 2), ...silence(3)] }),
  );
  expect(loaded?.message?.id).toBe("m2");
  expect(loaded?.seq).toBe(4);
  // Nothing ever spoke: no message, still a seq.
  expect(previewOf("a", chat({ loaded: true, messages: silence(1) }))).toMatchObject({
    message: null,
    seq: 2,
  });
});

test("a background chat that only heard silence keeps the seeded message, which nothing replaced", () => {
  const seeded = preview("a", 2);
  const quiet = previewOf("a", chat({ messages: silence(3) }), seeded);
  expect(quiet?.message).toBe(seeded.message);
  expect(quiet?.seq).toBe(4);
  // Without a seed there is nothing to show; a loaded chat trusts itself.
  expect(previewOf("a", chat({ messages: silence(3) }))?.message).toBeNull();
  expect(previewOf("a", chat({ loaded: true, messages: silence(3) }), seeded)?.message).toBeNull();
  // The seed's own latest seq counts until the store knows more.
  expect(previewOf("a", chat({ messages: [message("m1", 1)] }), { ...seeded, seq: 5 })?.seq).toBe(
    5,
  );
});

test("a background chat the stream started previews as soon as it has a run or a message", () => {
  const run = { id: "run-1", status: "queued" as const, createdAt: "2026-01-01T00:00:00.000Z" };
  expect(previewOf("a", chat({ run }))?.run).toBe(run);
  expect(previewOf("a", chat({ messages: [message("m1", 1)] }))?.message?.id).toBe("m1");
});

test("the store's preview wins over the seeded one; the seed fills the rest", () => {
  const seeded = seedPreviews([preview("a", 1), preview("b", 4)]);
  const chats = { a: chat({ loaded: true, messages: [message("m9", 9)] }) };
  const previews = derivePreviews([bot("a"), bot("b"), bot("c")], seeded, chats);
  expect(previews.a?.message?.seq).toBe(9);
  expect(previews.b).toBe(seeded.b);
  expect(previews.c).toBeUndefined();
});
