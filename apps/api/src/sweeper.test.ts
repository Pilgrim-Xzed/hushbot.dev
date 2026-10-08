import type { Session } from "@hush/core";
import { createMemoryRepos } from "@hush/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_SWEEP_MS, startSessionSweeper } from "./sweeper.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function session(tokenHash: string, expiresAt: Date): Session {
  return { tokenHash, userId: "user-1", createdAt: new Date(0), expiresAt };
}

describe("session sweeper", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sweeps at once and then hourly, without holding the process open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const repos = createMemoryRepos();
    let now = new Date("2026-03-01T00:00:00.000Z");
    await repos.sessions.create(session("expired", new Date("2026-02-28T00:00:00.000Z")));
    await repos.sessions.create(session("later", new Date("2026-03-01T00:30:00.000Z")));

    const stop = startSessionSweeper({ repos, now: () => now });
    await sleep(1);
    expect(await repos.sessions.findByTokenHash("expired")).toBeNull();
    expect(await repos.sessions.findByTokenHash("later")).not.toBeNull();

    now = new Date("2026-03-01T01:00:00.000Z");
    vi.advanceTimersByTime(SESSION_SWEEP_MS);
    await sleep(1);
    expect(await repos.sessions.findByTokenHash("later")).toBeNull();

    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unrefs its timer", () => {
    const unref = vi.fn();
    const spy = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue({ unref } as unknown as ReturnType<typeof setInterval>);
    try {
      startSessionSweeper({ repos: createMemoryRepos(), now: () => new Date() });
      expect(unref).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });
});
