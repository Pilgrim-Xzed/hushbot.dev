import { afterEach, describe, expect, it, vi } from "vitest";
import { SCHEDULE_TICK_MS, startScheduler } from "./scheduler.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("scheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ticks at once and then every interval, without holding the process open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const tick = vi.fn(async () => {});

    const stop = startScheduler(tick);
    await sleep(1);
    expect(tick).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(SCHEDULE_TICK_MS - 1);
    await sleep(1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await sleep(1);
    expect(tick).toHaveBeenCalledTimes(2);

    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(SCHEDULE_TICK_MS);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("skips a tick while the last one is still running", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let finish: () => void = () => {};
    const tick = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    const stop = startScheduler(tick, 1_000);
    vi.advanceTimersByTime(3_000);
    await sleep(1);
    expect(tick).toHaveBeenCalledTimes(1);

    finish();
    await sleep(1);
    vi.advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps ticking after a failed tick", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const tick = vi.fn(async () => {
      throw new Error("database hiccup");
    });

    const stop = startScheduler(tick, 1_000);
    await sleep(1);
    vi.advanceTimersByTime(1_000);
    await sleep(1);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it("unrefs its timer", () => {
    const unref = vi.fn();
    const spy = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue({ unref } as unknown as ReturnType<typeof setInterval>);
    try {
      startScheduler(async () => {});
      expect(unref).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });
});
