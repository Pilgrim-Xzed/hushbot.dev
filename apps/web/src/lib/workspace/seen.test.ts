import type { Bot, ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { expect, test } from "vitest";
import { adoptSeen, advanceSeen, mergeStoredSeen } from "./seen";

const bot = (id: string): Bot => ({
  id,
  name: id,
  description: "",
  character: "hush",
  computerType: "cloud",
  createdAt: "2026-01-01T00:00:00.000Z",
});

const message = (seq: number): Message => ({
  id: `m-${seq}`,
  seq,
  role: "bot",
  blocks: [],
  createdAt: "2026-01-01T00:00:00.000Z",
});

const preview = (botId: string, seq?: number): ChatPreview => ({
  botId,
  message: seq === undefined ? null : message(seq),
  run: null,
  control: BOT_CONTROL,
});

test("a bot first seen adopts its current seq; known bots and unknown previews are left alone", () => {
  const seen = { a: 3 };
  const adopted = adoptSeen(seen, [bot("a"), bot("b"), bot("c")], {
    a: preview("a", 9),
    b: preview("b", 5),
  });
  expect(adopted).toEqual({ a: 3, b: 5 });
  expect(seen).toEqual({ a: 3 });
  // A bot without a message yet adopts zero.
  expect(adoptSeen({}, [bot("d")], { d: preview("d") })).toEqual({ d: 0 });
});

test("nothing to adopt answers null", () => {
  expect(adoptSeen({ a: 1 }, [bot("a"), bot("b")], { a: preview("a", 2) })).toBeNull();
});

test("the open chat's mark only ever moves forward", () => {
  expect(advanceSeen({ a: 2 }, "a", 5)).toEqual({ a: 5 });
  expect(advanceSeen({}, "a", 1)).toEqual({ a: 1 });
  expect(advanceSeen({ a: 5 }, "a", 5)).toBeNull();
  expect(advanceSeen({ a: 5 }, "a", 3)).toBeNull();
  expect(advanceSeen({ a: 5 }, "a", undefined)).toBeNull();
});

test("another window's marks merge in, keeping the same map when nothing moved", () => {
  const current = { a: 4, b: 2 };
  expect(mergeStoredSeen(current, { a: 4, b: 1 })).toBe(current);
  expect(mergeStoredSeen(current, { b: 7, c: 1 })).toEqual({ a: 4, b: 7, c: 1 });
});
