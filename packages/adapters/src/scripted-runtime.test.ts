import { MarketingCardSchema } from "@hush/contracts";
import type { AgentRunRequest, AgentRuntimeEvent } from "@hush/core";
import { CRITIC_SYSTEM, itemToolDefs } from "@hush/core";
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
    const bodyOf = (calls: { input: unknown }[]) =>
      (calls[0]?.input as { body: string } | undefined)?.body;
    expect(bodyOf(second.calls)).not.toBe(bodyOf(first.calls));
  });

  it("records the weekly review in a due Measure run: one X experiment within the limits", async () => {
    // The tool as a due Measure run offers it, so its own schema checks the input.
    const tools = itemToolDefs({ update: false, planReview: true }).filter(
      (tool) => tool.name === "plan_review",
    );
    const due = request({
      prompt: "Slot Measure. Read the Product brief.\n\nSince your last run:\n- Weekly review due.",
      tools,
    });
    expect(await drain(createScriptedRuntime().run(due.request))).toBe(
      "I recorded the weekly review.",
    );
    expect(due.calls.map((call) => call.name)).toEqual(["plan_review"]);
    const [planReview] = tools;
    expect(planReview?.inputSchema.safeParse(due.calls[0]?.input).success).toBe(true);
    expect(due.calls[0]?.input).toMatchObject({
      experiment: { change: expect.any(String) },
      cadence: { x: 7 },
    });
    // A refusal is said plainly; without plan_review (no review due) Measure runs as usual.
    const refused = request({
      prompt: "Slot Measure. Read it.",
      tools,
      executeTool: async () => ({
        parts: [{ type: "text", text: "This week's review is already recorded." }],
        isError: true,
      }),
    });
    expect(await drain(createScriptedRuntime().run(refused.request))).toBe(
      "I couldn't record the weekly review this run.",
    );
    const notDue = request({ prompt: "Slot Measure. Read it." });
    expect(await drain(createScriptedRuntime().run(notDue.request))).toContain("Hello.");
    expect(notDue.calls).toEqual([]);
  });

  it("presents a plan card for X when asked to plan the marketing", async () => {
    const tools = [{ name: "present_marketing", description: "", inputSchema: z.object({}) }];
    const { request: chat, calls } = request({ prompt: "Plan my marketing, please.", tools });
    await drain(createScriptedRuntime().run(chat));
    expect(calls).toEqual([
      {
        name: "present_marketing",
        input: expect.objectContaining({
          card: expect.objectContaining({
            type: "plan",
            channels: [expect.objectContaining({ id: "x" })],
          }),
        }),
      },
    ]);
    // The card the owner confirms must be a valid plan card.
    const card = (calls[0]?.input as { card: unknown }).card;
    expect(MarketingCardSchema.safeParse(card).success).toBe(true);
  });

  it("leaves other slots and chats to the usual run", async () => {
    const tools = [{ name: "propose_post", description: "", inputSchema: z.object({}) }];
    const { request: content, calls } = request({ prompt: "Slot Content. Read it.", tools });
    expect(await drain(createScriptedRuntime().run(content))).toContain("Hello.");
    expect(calls).toEqual([]);
  });
});
