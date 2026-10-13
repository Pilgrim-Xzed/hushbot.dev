import type { JobDeps } from "@hush/core";
import { JOB_HANDLERS, JOB_NAMES } from "@hush/core";
import type { JobHelpers } from "graphile-worker";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createJobTasks, heartbeat, taskRegistry } from "./tasks.js";

const deps = {
  repos: {},
  now: () => new Date("2026-10-11T07:00:00.000Z"),
  fetch: { fetchText: vi.fn() },
} as unknown as JobDeps;
const helpers = {} as JobHelpers;

describe("task registry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("contains heartbeat", () => {
    expect(Object.keys(taskRegistry)).toContain("heartbeat");
    expect(taskRegistry.heartbeat).toBe(heartbeat);
  });

  it("runs heartbeat offline and logs a line without identifiers", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await heartbeat({}, helpers);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("heartbeat");
  });

  it("registers one task per ledger job over the shared handlers", async () => {
    const tasks = createJobTasks(deps);
    expect(Object.keys(tasks)).toEqual([...JOB_NAMES]);
    const handler = vi.spyOn(JOB_HANDLERS, "measure.item").mockResolvedValue();
    await tasks["measure.item"]?.({ botId: "bot-1", itemId: "item-1", extra: "x" }, helpers);
    expect(handler).toHaveBeenCalledWith(deps, { botId: "bot-1", itemId: "item-1" });
  });

  it("drops a payload that is not ours and keeps the handler's failure bare", async () => {
    const tasks = createJobTasks(deps);
    const handler = vi
      .spyOn(JOB_HANDLERS, "site.snapshot")
      .mockRejectedValue(new Error("secret: https://owner.example/private?token=abc"));
    await tasks["site.snapshot"]?.("not a payload", helpers);
    await tasks["site.snapshot"]?.({ itemId: "no bot" }, helpers);
    expect(handler).not.toHaveBeenCalled();
    await expect(
      tasks["site.snapshot"]?.({ botId: "bot-1", url: "https://owner.example/" }, helpers),
    ).rejects.toThrow(/^site\.snapshot failed$/);
  });
});
