import type { Bot, ChatPreview, Message } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { expect, test } from "vitest";
import { adoptSeen, advanceSeen, latestSeq, mergeStoredSeen } from "./seen";

const bot = (id: string): Bot => ({
  id,
  name: id,
  description: "",
  character: "hush",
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

test("a known bot moves past silent occurrences, never past something unread", () => {
  // The chat is at seq 7, its last word at 5: the mark at 5 has read it all.
  const quiet = { ...preview("a", 5), seq: 7 };
  expect(adoptSeen({ a: 5 }, [bot("a")], { a: quiet })).toEqual({ a: 7 });
  expect(adoptSeen({ a: 6 }, [bot("a")], { a: quiet })).toEqual({ a: 7 });
  expect(adoptSeen({ a: 7 }, [bot("a")], { a: quiet })).toBeNull();
  // The reply at 5 is unread: the mark stays until the chat is read.
  expect(adoptSeen({ a: 4 }, [bot("a")], { a: quiet })).toBeNull();
  // A chat that only ever heard silence is read.
  expect(adoptSeen({ a: 0 }, [bot("a")], { a: { ...preview("a"), seq: 2 } })).toEqual({ a: 2 });
  // A new bot adopts the latest seq, silent or not.
  expect(adoptSeen({}, [bot("a")], { a: quiet })).toEqual({ a: 7 });
});

test("the latest seq is the server's, or the message's from an older server", () => {
  expect(latestSeq({ ...preview("a", 5), seq: 7 })).toBe(7);
  expect(latestSeq(preview("a", 5))).toBe(5);
  expect(latestSeq(preview("a"))).toBeUndefined();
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
