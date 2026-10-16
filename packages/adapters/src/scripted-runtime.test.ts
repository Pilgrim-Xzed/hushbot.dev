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

  it("with a computer, says what it is doing, works with a note between calls, then answers", async () => {
    const tools = ["spaces_list", "shell", "computer_observe"].map((name) => ({
      name,
      description: "",
      inputSchema: z.object({}),
    }));
    const { request: run, calls } = request({ tools });
    const order: string[] = [];
    for await (const event of createScriptedRuntime().run(run)) {
      if (event.type === "text") order.push(`text:${event.delta}`);
      if (event.type === "tool.called") order.push(`call:${event.name}`);
    }
    expect(order).toEqual([
      "text:Checking the computer.",
      "call:spaces_list",
      "call:shell",
      "text:The command ran; one look at the screen to be sure.",
      "call:computer_observe",
      "text:Ran a shell check (exit code unknown) and took a look at the screen.",
    ]);
    expect(calls.map((call) => call.name)).toEqual(["spaces_list", "shell", "computer_observe"]);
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
    const bodyOf = (calls: { input: unknown }[]) =>
      (calls[0]?.input as { body: string } | undefined)?.body;
    expect(bodyOf(second.calls)).not.toBe(bodyOf(first.calls));
  });

  it("replies once in a Growth slot through the journal, and leaves a thread it already answered", async () => {
    const names = [
      "skill_read",
      "computer_observe",
      "computer_act",
      "browser_activity_begin",
      "browser_activity_record",
    ];
    const tools = names.map((name) => ({ name, description: "", inputSchema: z.object({}) }));
    const prompt =
      "Scheduled task. Instruction:\nSlot Growth. Your owner authorized recurring publishing and replies for the approved campaign on these channels only: threads, discord. Read skill_read social_growth.";
    const journal = new Map<string, number>();
    const order: string[] = [];
    const executeTool: AgentRunRequest["executeTool"] = async (name, input) => {
      order.push(name);
      if (name !== "browser_activity_begin") return { parts: [{ type: "text", text: "ok" }] };
      const { targetUrl } = input as { targetUrl: string };
      const attempt = journal.get(targetUrl);
      journal.set(targetUrl, 1);
      return {
        parts: [
          {
            type: "text",
            text: JSON.stringify(
              attempt
                ? { sendAllowed: false, entry: { id: "e1", attempt } }
                : { sendAllowed: true, entry: { id: "e1", attempt: 1 } },
            ),
          },
        ],
      };
    };
    const runtime = createScriptedRuntime();
    const first = request({ prompt, tools, executeTool });
    expect(await drain(runtime.run(first.request))).toBe(
      "Replied in one threads thread and recorded it. Nothing else was due this run.",
    );
    expect(order).toEqual([
      "skill_read",
      "computer_observe",
      "browser_activity_begin",
      "computer_act",
      "browser_activity_record",
    ]);
    const seen = [...journal.keys()];
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^https:\/\/www\.threads\.com\/t\//);
    // The scripted threads rotate, so the fourth run meets the first thread again.
    for (let i = 0; i < 2; i += 1)
      await drain(runtime.run(request({ prompt, tools, executeTool }).request));
    const again = request({ prompt, tools, executeTool });
    expect(await drain(runtime.run(again.request))).toBe(
      "I had already replied in that threads thread, so I left it alone this run.",
    );
    // With the playbook inlined and a page reader offered, it reads the thread as text and skips skill_read.
    const richer = request({
      prompt,
      system: "You are a bot.\n\nYour social_growth playbook:\n\n# Social growth\n…",
      tools: [...tools, { name: "computer_read", description: "", inputSchema: z.object({}) }],
      executeTool: async (name, input) => {
        order.push(`2:${name}`);
        if (name === "computer_read")
          expect(input).toEqual({ url: expect.stringMatching(/^https:/) });
        return name === "browser_activity_begin"
          ? {
              parts: [
                {
                  type: "text",
                  text: JSON.stringify({ sendAllowed: true, entry: { id: "e2", attempt: 1 } }),
                },
              ],
            }
          : { parts: [{ type: "text", text: "ok" }] };
      },
    });
    await drain(runtime.run(richer.request));
    expect(order.filter((name) => name.startsWith("2:"))).toEqual([
      "2:computer_read",
      "2:computer_observe",
      "2:browser_activity_begin",
      "2:computer_act",
      "2:browser_activity_record",
    ]);
  });

  it("leaves other slots and chats to the usual run", async () => {
    const tools = [{ name: "propose_post", description: "", inputSchema: z.object({}) }];
    const { request: content, calls } = request({ prompt: "Slot Content. Read it.", tools });
    expect(await drain(createScriptedRuntime().run(content))).toContain("Hello.");
    expect(calls).toEqual([]);
  });
});
