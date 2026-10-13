import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { CRITIC_SYSTEM } from "@hush/core";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createScriptedRuntime } from "./scripted-runtime.js";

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
});
