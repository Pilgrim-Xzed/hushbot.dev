import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { CRITIC_SYSTEM } from "@hush/core";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createScriptedRuntime, SCRIPTED_PAUSE_MS } from "./scripted-runtime.js";

function request(overrides: Partial<AgentRunRequest>): {
  request: AgentRunRequest;
  calls: { name: string; input: unknown }[];
} {
  const calls: { name: string; input: unknown }[] = [];
  return {
    calls,
    request: {
      runId: "run-1",
      system: "You are a bot.",
      history: [],
      prompt: "Hi",
      tools: [],
      executeTool: async (name, input) => {
        calls.push({ name, input });
        return { parts: [{ type: "text", text: "ok" }] };
      },
      signal: new AbortController().signal,
      ...overrides,
    },
  };
}

async function drain(events: AsyncIterable<AgentRuntimeEvent>): Promise<string | undefined> {
  let done: string | undefined;
  for await (const event of events) if (event.type === "done") done = event.text;
  return done;
}

describe("the default scripted run", () => {
  it("passes every draft the copy critic reads", async () => {
    const { request: critic, calls } = request({ system: CRITIC_SYSTEM, prompt: "A draft" });
    expect(await drain(createScriptedRuntime().run(critic))).toBe("PASS");
    expect(calls).toEqual([]);
  });

  it("proposes one X post in the Social slot, a different one each run", async () => {
    const tools = [{ name: "propose_post", description: "", inputSchema: z.object({}) }];
    const runtime = createScriptedRuntime();
    const first = request({ prompt: "Slot Social. First read the Product brief.", tools });
    expect(await drain(runtime.run(first.request))).toBe("I proposed one post for X.");
    const second = request({ prompt: "Slot Social. First read the Product brief.", tools });
    await drain(runtime.run(second.request));
    expect(first.calls).toEqual([
      { name: "propose_post", input: expect.objectContaining({ channel: "x", kind: "post" }) },
    ]);
    const bodyOf = (calls: { input: unknown }[]) => (calls[0]?.input as { body: string }).body;
    expect(bodyOf(second.calls)).not.toBe(bodyOf(first.calls));
  });

  it("leaves other slots and chats to the usual run", async () => {
    const tools = [{ name: "propose_post", description: "", inputSchema: z.object({}) }];
    const { request: content, calls } = request({ prompt: "Slot Content. Read it.", tools });
    expect(await drain(createScriptedRuntime().run(content))).toContain("Hello.");
    expect(calls).toEqual([]);
  });

  it("takes its time when told to, and stops at once when the run is stopped", async () => {
    vi.useFakeTimers();
    try {
      const slow = request({ prompt: "Take your time: what is due?" });
      const reply = drain(createScriptedRuntime().run(slow.request));
      let settled = false;
      void reply.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(SCRIPTED_PAUSE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await reply).toContain("Hello.");

      const controller = new AbortController();
      const stopped = request({ prompt: "take your time", signal: controller.signal });
      const events: AgentRuntimeEvent[] = [];
      const run = (async () => {
        for await (const event of createScriptedRuntime().run(stopped.request)) events.push(event);
      })();
      controller.abort();
      await run;
      expect(events).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
