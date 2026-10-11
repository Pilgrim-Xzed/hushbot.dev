import { describe, expect, it } from "vitest";
import {
  createTokenBucket,
  MAX_STREAMS_PER_LINK,
  NEW_STREAM_BURST,
  NEW_STREAMS_PER_SECOND,
  UPLOAD_BURST_BYTES,
  UPLOAD_BYTES_PER_SECOND,
} from "./link-limits.js";

describe("link limits", () => {
  it("caps a link at 64 streams, 20 new a second with bursts of 60, and 8 Mbit/s up", () => {
    expect(MAX_STREAMS_PER_LINK).toBe(64);
    expect(NEW_STREAMS_PER_SECOND).toBe(20);
    expect(NEW_STREAM_BURST).toBe(60);
    expect(UPLOAD_BYTES_PER_SECOND * 8).toBe(8_000_000);
    expect(UPLOAD_BURST_BYTES).toBe(UPLOAD_BYTES_PER_SECOND);
  });
});

describe("createTokenBucket", () => {
  it("starts full, empties, and refills at the rate up to the burst", () => {
    let clock = 0;
    const bucket = createTokenBucket(20, 60, () => clock);
    let taken = 0;
    while (bucket.take(1)) taken += 1;
    expect(taken).toBe(60);
    expect(bucket.waitMs(1)).toBe(50);
    clock += 49;
    expect(bucket.take(1)).toBe(false);
    clock += 1;
    expect(bucket.take(1)).toBe(true);
    clock += 60_000;
    taken = 0;
    while (bucket.take(1)) taken += 1;
    expect(taken).toBe(60);
  });

  it("takes all or nothing and says how long the rest takes", () => {
    let clock = 0;
    const bucket = createTokenBucket(1000, 1000, () => clock);
    expect(bucket.take(600)).toBe(true);
    expect(bucket.take(600)).toBe(false);
    expect(bucket.waitMs(600)).toBe(200);
    expect(bucket.waitMs(400)).toBe(0);
    clock += 200;
    expect(bucket.take(600)).toBe(true);
  });
});
