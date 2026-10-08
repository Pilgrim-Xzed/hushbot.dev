import type { JobHelpers } from "graphile-worker";
import { describe, expect, it, vi } from "vitest";

import { heartbeat, taskRegistry } from "./tasks.js";

describe("task registry", () => {
  it("contains heartbeat", () => {
    expect(Object.keys(taskRegistry)).toContain("heartbeat");
    expect(taskRegistry.heartbeat).toBe(heartbeat);
  });

  it("runs heartbeat offline and logs a line without identifiers", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await heartbeat({}, {} as JobHelpers);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith("heartbeat");
    } finally {
      log.mockRestore();
    }
  });
});
