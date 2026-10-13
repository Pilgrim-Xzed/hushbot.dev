import type {
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
  AgentToolResult,
  AgentToolResultPart,
} from "@hush/core";
import { CRITIC_SYSTEM } from "@hush/core";

/** One deterministic step of a scripted run. */
export type ScriptedTurn =
  | { kind: "text"; delta: string }
  | { kind: "tool"; name: string; input?: unknown }
  | { kind: "done"; text: string };

export interface ScriptedRuntimeOptions {
  /** Replayed verbatim; omitted for the default tool-exercising run. */
  script?: ScriptedTurn[];
}

/**
 * Deterministic, offline runtime for tests and first-run demos. Tool calls go
 * through `request.executeTool` exactly like a real runtime's would, and a
 * step ends before each tool call and at the end, like a model's would. A
 * turn-ending tool that succeeds ends the run there, as it ends a model's.
 */
export function createScriptedRuntime(options: ScriptedRuntimeOptions = {}): AgentRuntime {
  const script = options.script;
  return {
    // No model at all: never claims confidential inference.
    inference: "standard",
    async *run(request) {
      if (script) {
        yield* replay(script, request);
        return;
      }
      yield* defaultRun(request);
    },
  };
}

async function* replay(
  script: readonly ScriptedTurn[],
  request: AgentRunRequest,
): AsyncGenerator<AgentRuntimeEvent> {
  let text = "";
  for (const turn of script) {
    if (request.signal.aborted) return;
    switch (turn.kind) {
      case "text":
        text += turn.delta;
        yield { type: "text", delta: turn.delta };
        break;
      case "tool": {
        const result = yield* callTool(request, turn.name, turn.input ?? {});
        if (endsTurn(request, turn.name) && !result.isError) {
          yield { type: "step.finished" };
          yield { type: "done", text: text.trim() };
          return;
        }
        break;
      }
      case "done":
        yield { type: "step.finished" };
        yield { type: "done", text: turn.text };
        return;
    }
  }
}

/**
 * Posts the Social slot proposes offline, in turn, so autopilot can be tried
 * end to end: each differs enough to pass the duplicate guard, and none
 * carries a figure the brief would have to back.
 */
const SCRIPTED_POSTS = [
  {
    title: "Plan the few things",
    body: "Most plans fail on Monday morning, not in the planning. Pick the few things that matter, block time for them first, and let the rest wait.",
  },
  {
    title: "Say no early",
    body: "A calm week starts with saying no early. Write down what you will not do this week, then plan around what is left.",
  },
  {
    title: "Keep what worked",
    body: "Busy is not the same as moving forward. Look back at last week, keep what worked, drop what did not, and plan from there.",
  },
  {
    title: "A plan you still follow",
    body: "The best plan is the one you still follow on Thursday. Keep yours short enough to read at a glance.",
  },
];
let scriptedPostTurn = 0;

/**
 * The weekly review a due Measure run records offline: one X experiment, at
 * 7 posts a week (within every ceiling, with or without a mandate, and above
 * the 4 an experiment needs), so the growth loop can be tried end to end.
 */
const SCRIPTED_REVIEW = {
  learned: "Posts that opened with a question drew the most replies.",
  experiment: { change: "Open each post with a question" },
  cadence: { x: 7 },
  topics: ["Planning the week"],
};

async function* defaultRun(request: AgentRunRequest): AsyncGenerator<AgentRuntimeEvent> {
  if (request.signal.aborted) return;
  const hasTool = (name: string) => request.tools.some((tool) => tool.name === name);
  if (hasTool("present_marketing") && /\bplan my marketing\b/i.test(request.prompt)) {
    // A plan card to confirm offline: confirming it turns on X and places the CMO's slots.
    const result = yield* callTool(request, "present_marketing", {
      intro: "Here is a plan to start with. Confirm it and I'll work on it every day.",
      card: {
        type: "plan",
        objective: "Grow awareness with a steady voice on X.",
        channels: [
          {
            id: "x",
            label: "X",
            rationale: "Where the audience already talks about planning.",
            deliverable: "Two short posts a day.",
          },
        ],
        metric: "Engaged rate per post, week over week.",
        budget: "No paid spend.",
      },
    });
    if (request.signal.aborted) return;
    const text = result.isError ? "I couldn't present the plan." : "";
    if (text) yield { type: "text", delta: text };
    yield { type: "step.finished" };
    yield { type: "done", text };
    return;
  }
  if (request.system === CRITIC_SYSTEM) {
    // The copy critic: offline, every draft passes.
    yield { type: "text", delta: "PASS" };
    yield { type: "step.finished" };
    yield { type: "done", text: "PASS" };
    return;
  }
  if (hasTool("propose_post") && /\bSlot Social\./.test(request.prompt)) {
    // The Social slot: propose one X post, as a model following the digest would.
    const post = SCRIPTED_POSTS[scriptedPostTurn++ % SCRIPTED_POSTS.length];
    const result = yield* callTool(request, "propose_post", {
      channel: "x",
      kind: "post",
      ...post,
    });
    if (request.signal.aborted) return;
    const text = result.isError
      ? "I couldn't propose a post this run."
      : "I proposed one post for X.";
    yield { type: "text", delta: text };
    yield { type: "step.finished" };
    yield { type: "done", text };
    return;
  }
  if (hasTool("plan_review") && /\bSlot Measure\./.test(request.prompt)) {
    // A due Measure run: record the weekly review, as a model following the digest would.
    const result = yield* callTool(request, "plan_review", SCRIPTED_REVIEW);
    if (request.signal.aborted) return;
    const text = result.isError
      ? "I couldn't record the weekly review this run."
      : "I recorded the weekly review.";
    yield { type: "text", delta: text };
    yield { type: "step.finished" };
    yield { type: "done", text };
    return;
  }
  if (hasTool("ask") && /ask me/i.test(request.prompt)) {
    // A question card to try offline: say so, ask, and end the reply.
    yield { type: "text", delta: "Happy to help. " };
    if (request.signal.aborted) return;
    yield* callTool(request, "ask", {
      question: "Where should we start?",
      options: [
        { label: "Quick summary", description: "A short overview" },
        { label: "Deep dive", description: "Every detail, with sources" },
        { label: "Just the steps" },
      ],
      recommended: 0,
    });
    if (request.signal.aborted) return;
    yield { type: "step.finished" };
    yield { type: "done", text: "Happy to help." };
    return;
  }
  // Every bot has its Spaces; only a bot with a computer has the shell.
  const spaces = hasTool("spaces_list");
  if (!hasTool("shell")) {
    yield { type: "text", delta: "Hello. " };
    if (request.signal.aborted) return;
    if (spaces) {
      yield* callTool(request, "spaces_list", {});
      if (request.signal.aborted) return;
    }
    const note = spaces
      ? "No computer is attached, so I only looked through my spaces."
      : "No computer is attached, so there is nothing to run.";
    yield { type: "text", delta: note };
    yield { type: "step.finished" };
    yield { type: "done", text: `Hello. ${note}` };
    return;
  }
  yield { type: "text", delta: "Checking the computer." };
  if (request.signal.aborted) return;
  if (spaces) {
    yield* callTool(request, "spaces_list", {});
    if (request.signal.aborted) return;
  }
  const shellResult = yield* callTool(request, "shell", { command: "echo hush" });
  if (request.signal.aborted) return;
  yield* callTool(request, "computer_observe", {});
  if (request.signal.aborted) return;
  const exitCode = /exit code: (-?\d+)/.exec(joinText(shellResult.parts))?.[1] ?? "unknown";
  const summary = `Ran a shell check (exit code ${exitCode}) and took a look at the screen.`;
  yield { type: "text", delta: summary };
  yield { type: "step.finished" };
  yield { type: "done", text: summary };
}

async function* callTool(
  request: AgentRunRequest,
  name: string,
  input: unknown,
): AsyncGenerator<AgentRuntimeEvent, AgentToolResult> {
  yield { type: "step.finished" };
  yield { type: "tool.called", name };
  const startedAt = Date.now();
  const result = await request.executeTool(name, input);
  yield {
    type: "tool.completed",
    name,
    outcome: result.isError ? "error" : "ok",
    durationMs: Date.now() - startedAt,
  };
  return result;
}

function endsTurn(request: AgentRunRequest, name: string): boolean {
  return request.tools.some((tool) => tool.name === name && tool.endsTurn);
}

function joinText(parts: readonly AgentToolResultPart[]): string {
  return parts
    .filter((part): part is Extract<AgentToolResultPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}
