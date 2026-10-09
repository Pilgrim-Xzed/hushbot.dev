import type { StreamFrame } from "@hush/contracts";
import { BOT_CONTROL } from "@hush/contracts";
import { expect, test } from "vitest";
import { computerStatusDelay, createComputerSeqs, freshAnswer } from "./chat-session";

test("the baseline backoff steps up and then repeats its last wait", () => {
  expect([0, 1, 2, 3, 4, 5, 9].map(computerStatusDelay)).toEqual([
    0, 500, 1_000, 2_000, 5_000, 5_000, 5_000,
  ]);
});

test("computer seqs grow per bot from status and control events only", () => {
  const seqs = createComputerSeqs();
  const frame = (botId: string, event: Extract<StreamFrame, { kind: "event" }>["event"]) =>
    ({ kind: "event", botId, event }) as StreamFrame;
  seqs.note(
    frame("a", { type: "computer.status", seq: 3, surface: "own", status: { state: "off" } }),
  );
  seqs.note(frame("a", { type: "computer.control", seq: 5, surface: "own", control: BOT_CONTROL }));
  seqs.note(
    frame("a", { type: "computer.status", seq: 2, surface: "own", status: { state: "off" } }),
  );
  seqs.note(frame("a", { type: "run.started", seq: 9, runId: "run-1" }));
  seqs.note({ kind: "heartbeat" });
  seqs.note(
    frame("b", { type: "computer.status", seq: 1, surface: "own", status: { state: "off" } }),
  );
  expect(seqs.of("a")).toEqual({ status: 3, control: 5 });
  expect(seqs.of("b")).toEqual({ status: 1, control: 0 });
  expect(seqs.of("c")).toEqual({ status: 0, control: 0 });
  // A copy: callers cannot move the tracker's own numbers.
  seqs.of("a").status = 99;
  expect(seqs.of("a").status).toBe(3);
});

test("an answer keeps only the fields no newer event has reported since it was asked", () => {
  const answer = { status: { state: "off" as const }, control: BOT_CONTROL };
  expect(freshAnswer({ status: 1, control: 1 }, { status: 1, control: 1 }, answer)).toEqual({
    status: answer.status,
    control: BOT_CONTROL,
  });
  expect(freshAnswer({ status: 1, control: 1 }, { status: 4, control: 1 }, answer)).toEqual({
    status: undefined,
    control: BOT_CONTROL,
  });
  expect(freshAnswer({ status: 1, control: 1 }, { status: 1, control: 2 }, answer)).toEqual({
    status: answer.status,
    control: undefined,
  });
  expect(
    freshAnswer({ status: 0, control: 0 }, { status: 0, control: 0 }, { status: answer.status }),
  ).toEqual({ status: answer.status, control: undefined });
});
