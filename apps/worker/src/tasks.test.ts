import type { JobDeps } from "@hush/core";
import { createBotLocks, createMemoryRepos, JOB_HANDLERS, JOB_NAMES } from "@hush/core";
import type { JobHelpers } from "graphile-worker";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createJobTasks, createScanTask, heartbeat, taskRegistry, workerLogger } from "./tasks.js";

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
    const tasks = createJobTasks(deps, createBotLocks());
    expect(Object.keys(tasks)).toEqual([...JOB_NAMES]);
    const handler = vi.spyOn(JOB_HANDLERS, "measure.item").mockResolvedValue();
    await tasks["measure.item"]?.({ botId: "bot-1", itemId: "item-1", extra: "x" }, helpers);
    expect(handler).toHaveBeenCalledWith(deps, { botId: "bot-1", itemId: "item-1" });
  });

  it("drops a payload that is not ours and keeps the handler's failure bare", async () => {
    const tasks = createJobTasks(deps, createBotLocks());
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

  it("does not forward Graphile error messages or scopes to the console", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    workerLogger.error("postgres://fixture-private-value");
    workerLogger.warn("fixture content");
    workerLogger.debug("fixture query");
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps scan enqueue failures bare rather than retaining driver details", async () => {
    const scanDeps = {
      ...deps,
      repos: {
        marketingItems: {
          listDue: async () => [{ id: "item", botId: "bot", status: "authorized", path: "api" }],
        },
      },
    } as unknown as JobDeps;
    const addJob = vi.fn(async () => Promise.reject(new Error("fixture-private-value")));
    await expect(createScanTask(scanDeps)({}, { addJob } as unknown as JobHelpers)).rejects.toThrow(
      /^scan failed$/,
    );
    expect(addJob).toHaveBeenCalledTimes(1);
  });

  it("recovers SEO ledger work after restart without putting patch content in the queue", async () => {
    const repos = createMemoryRepos();
    const pending = vi.spyOn(repos.seo, "pending").mockResolvedValue([
      {
        userId: "owner",
        data: { id: "change", botId: "bot", summary: "Private patch content" },
      },
    ] as unknown as Awaited<ReturnType<typeof repos.seo.pending>>);
    const scanDeps = {
      ...deps,
      repos,
      connections: { repos },
    } as unknown as JobDeps;
    const addJob = vi.fn(async () => ({}));
    const scan = createScanTask(scanDeps);
    await scan({}, { addJob } as unknown as JobHelpers);
    expect(pending).toHaveBeenCalledWith(new Date("2026-10-11T06:55:00.000Z"), 20);
    expect(addJob.mock.calls).toEqual([
      ["seo.refresh", { botId: "bot", itemId: "change" }, { jobKey: "seo.refresh:change" }],
    ]);
    const handler = vi.spyOn(JOB_HANDLERS, "seo.refresh").mockResolvedValue();
    await createJobTasks(scanDeps, createBotLocks())["seo.refresh"]?.(
      { botId: "bot", itemId: "change" },
      helpers,
    );
    expect(handler).toHaveBeenCalledWith(scanDeps, { botId: "bot", itemId: "change" });
    addJob.mockClear();
    await createScanTask({ ...scanDeps, connections: null })({}, {
      addJob,
    } as unknown as JobHelpers);
    expect(addJob).not.toHaveBeenCalled();
  });
});
