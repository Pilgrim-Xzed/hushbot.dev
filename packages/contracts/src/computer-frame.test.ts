import { describe, expect, it } from "vitest";
import { ComputerFrameMetaSchema, ComputerFrameRequestSchema } from "./computer-frame.js";

const frame = {
  revision: "boot_frame-2",
  width: 960,
  height: 600,
  screen: { width: 1920, height: 1200 },
};

describe("computer frame protocol", () => {
  it("accepts a full frame and a patch entirely within its encoded canvas", () => {
    expect(ComputerFrameMetaSchema.parse(frame)).toEqual(frame);
    const patch = { base: "boot_frame-1", x: 800, y: 500, width: 160, height: 100 };
    expect(ComputerFrameMetaSchema.parse({ ...frame, patch }).patch).toEqual(patch);
  });

  it.each([
    { revision: "../other-screen" },
    { width: 1921 },
    { height: 0 },
    { screen: { width: 500, height: 1200 } },
    { screen: { width: 1920, height: 16_385 } },
    { patch: { base: "r1", x: -1, y: 0, width: 10, height: 10 } },
    { patch: { base: "r1", x: 950, y: 0, width: 11, height: 10 } },
    { patch: { base: "r1", x: 0, y: 590, width: 10, height: 11 } },
    { patch: { base: "r1", x: 0, y: 0, width: 0, height: 10 } },
  ])("rejects malformed or oversized frame metadata: %j", (change) => {
    expect(ComputerFrameMetaSchema.safeParse({ ...frame, ...change }).success).toBe(false);
  });

  it("accepts bounded options but rejects a caller-controlled screen or unbounded revision", () => {
    expect(ComputerFrameRequestSchema.parse({ after: "r_1", maxWidth: 960 })).toEqual({
      after: "r_1",
      maxWidth: 960,
    });
    expect(ComputerFrameRequestSchema.parse({ maxWidth: 1920, waitMs: 10_000 })).toEqual({
      maxWidth: 1920,
      waitMs: 10_000,
    });
    for (const request of [
      { maxWidth: 0 },
      { maxWidth: 1921 },
      { waitMs: -1 },
      { waitMs: 10_001 },
      { waitMs: 1.5 },
      { after: "x".repeat(81) },
      { screen: "another-bot" },
    ]) {
      expect(ComputerFrameRequestSchema.safeParse(request).success).toBe(false);
    }
  });
});
