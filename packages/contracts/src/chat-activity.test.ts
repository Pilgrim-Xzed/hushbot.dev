import { describe, expect, it } from "vitest";
import { ImageBlockSchema, StepsBlockSchema } from "./chat.js";

describe("durable chat activity", () => {
  it("accepts legacy aggregate steps and new per-call outcomes", () => {
    expect(
      StepsBlockSchema.parse({ kind: "steps", steps: [{ label: "Shell", count: 3 }] }).steps,
    ).toEqual([{ label: "Shell", count: 3 }]);
    for (const status of ["running", "complete", "error", "stopped"]) {
      expect(
        StepsBlockSchema.parse({
          kind: "steps",
          steps: [{ label: "Shell", count: 1, callId: "call-1", status, durationMs: 12 }],
        }).steps[0],
      ).toMatchObject({ callId: "call-1", status, durationMs: 12 });
    }
  });

  it("accepts only bounded screenshot references instead of inline data or remote URLs", () => {
    const image = {
      kind: "image",
      imageId: "00000000-0000-4000-8000-000000000001",
      width: 1280,
      height: 800,
      mediaType: "image/png",
      alt: "Computer screenshot",
      surface: "own",
    };
    expect(ImageBlockSchema.parse(image)).toEqual(image);
    for (const change of [
      { imageId: "https://example.invalid/screenshot" },
      { imageId: "data:image/png;base64,aGk=" },
      { width: 0 },
      { height: 16385 },
      { mediaType: "image/svg+xml" },
    ]) {
      expect(ImageBlockSchema.safeParse({ ...image, ...change }).success).toBe(false);
    }
  });
});
