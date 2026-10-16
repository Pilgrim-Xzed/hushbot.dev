import type {
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
  AgentToolResult,
  AgentToolResultPart,
  DoneReason,
} from "@hush/core";
import { CRITIC_SYSTEM } from "@hush/core";

/** One deterministic step of a scripted run. */
export type ScriptedTurn =
  | { kind: "text"; delta: string }
  | { kind: "tool"; name: string; input?: unknown }
  /** Why the run ended; end_turn unless the script says otherwise. */
  | { kind: "done"; text: string; reason?: DoneReason };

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
          yield { type: "done", text: text.trim(), reason: "end_turn" };
          return;
        }
        break;
      }
      case "done":
        yield { type: "step.finished" };
        yield { type: "done", text: turn.text, reason: turn.reason ?? "end_turn" };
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
 * Where the Growth and Follow-up slots reply offline: one public thread per
 * platform, so the journal's reply key (platform, target) is exercised end
 * to end. A second run on the same thread meets the duplicate guard, as a
 * model's would, and says so.
 */
const SCRIPTED_THREADS: Readonly<Record<string, readonly string[]>> = {
  x: [
    "https://x.com/i/status/1900000000000000001",
    "https://x.com/i/status/1900000000000000002",
    "https://x.com/i/status/1900000000000000003",
  ],
  threads: [
    "https://www.threads.com/t/ScriptedThread1",
    "https://www.threads.com/t/ScriptedThread2",
    "https://www.threads.com/t/ScriptedThread3",
  ],
  // Under a mandate a Reddit address names its subreddit: one per subreddit a day.
  reddit: [
    "https://www.reddit.com/r/startups/comments/scr1pt1/scripted_thread/",
    "https://www.reddit.com/r/SaaS/comments/scr1pt2/scripted_thread/",
    "https://www.reddit.com/r/Entrepreneur/comments/scr1pt3/scripted_thread/",
  ],
  instagram: [
    "https://www.instagram.com/p/ScriptedPost1/",
    "https://www.instagram.com/p/ScriptedPost2/",
    "https://www.instagram.com/p/ScriptedPost3/",
  ],
  discord: [
    "https://discord.com/channels/100000000000000001/100000000000000002",
    "https://discord.com/channels/100000000000000001/100000000000000003",
    "https://discord.com/channels/100000000000000001/100000000000000004",
  ],
  linkedin: [
    "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000001/",
    "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000002/",
    "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000003/",
  ],
};
const SCRIPTED_REPLIES = [
  "The part people skip is the first week: pick one place where your buyers already ask questions and answer there daily. I work on Hush, which runs that routine from its own computer, but the habit matters more than the tool.",
  "Worth separating two things: posting and replying. Replies compound faster for a new product because they land where the question already is.",
  "If it helps, the test I use is whether the reply would stand on its own without the product link. If not, leave the link out.",
];
let scriptedReplyTurn = 0;

/** The slot's channels from its saved instruction ("these channels only: x, threads."). */
function scriptedChannels(prompt: string): string[] {
  const match = /these channels only: ([a-z, ]+)\./.exec(prompt);
  return match?.[1] ? match[1].split(",").map((channel) => channel.trim()) : [];
}

/**
 * A Growth or Follow-up slot, offline: read the playbook, look at the
 * screen, reserve one reply on the first selected platform that has a
 * scripted thread, act, and record what was seen. Every step goes through the
 * real tools, so the journal, the gate and the schedule bookkeeping are the
 * ones a model would meet.
 */
async function* growthRun(request: AgentRunRequest): AsyncGenerator<AgentRuntimeEvent> {
  const platform = scriptedChannels(request.prompt).find((channel) => channel in SCRIPTED_THREADS);
  const threads = platform ? SCRIPTED_THREADS[platform] : undefined;
  const finish = function* (text: string): Generator<AgentRuntimeEvent> {
    yield { type: "text", delta: text };
    yield { type: "step.finished" };
    yield { type: "done", text };
  };
  if (!platform || !threads) {
    yield* finish("None of this slot's channels has a scripted thread; nothing to do offline.");
    return;
  }
  const hasTool = (name: string) => request.tools.some((tool) => tool.name === name);
  // The playbook is inlined in the instructions of a browser slot; an older
  // prompt still offers skill_read, and a scripted run reads it then.
  if (!/# Social growth/.test(request.system) && hasTool("skill_read")) {
    yield* callTool(request, "skill_read", { skillId: "social_growth" });
    if (request.signal.aborted) return;
  }
  const turn = scriptedReplyTurn++;
  const targetUrl = threads[turn % threads.length] as string;
  const content = SCRIPTED_REPLIES[turn % SCRIPTED_REPLIES.length] as string;
  // Read the thread as text where the computer can, then look at the screen
  // once: an unattended run's first action needs a screenshot behind it.
  if (hasTool("computer_read")) {
    yield* callTool(request, "computer_read", { url: targetUrl });
    if (request.signal.aborted) return;
  }
  yield* callTool(request, "computer_observe", {});
  if (request.signal.aborted) return;
  const begun = yield* callTool(request, "browser_activity_begin", {
    platform,
    action: "reply",
    targetUrl,
    content,
  });
  if (request.signal.aborted) return;
  let reservation: { id: string; attempt: number } | undefined;
  let allowed = false;
  try {
    const parsed = JSON.parse(joinText(begun.parts)) as {
      sendAllowed?: boolean;
      entry?: { id: string; attempt: number };
    };
    allowed = parsed.sendAllowed === true;
    reservation = parsed.entry;
  } catch {
    // A refusal in prose: nothing is sent.
  }
  if (begun.isError || !allowed || !reservation) {
    yield* finish(
      allowed
        ? "I couldn't reserve the reply, so nothing was sent."
        : `I had already replied in that ${platform} thread, so I left it alone this run.`,
    );
    return;
  }
  yield* callTool(request, "computer_act", {
    actions: [
      { type: "click", x: 640, y: 420 },
      { type: "type", text: content },
      { type: "key", keys: "ctrl+Return" },
    ],
  });
  if (request.signal.aborted) return;
  const recorded = yield* callTool(request, "browser_activity_record", {
    id: reservation.id,
    attempt: reservation.attempt,
    status: "confirmed",
    observation: "visible",
    referenceUrl: targetUrl,
  });
  if (request.signal.aborted) return;
  yield* finish(
    recorded.isError
      ? `I replied in one ${platform} thread but couldn't record it; check the journal.`
      : `Replied in one ${platform} thread and recorded it. Nothing else was due this run.`,
  );
}

async function* defaultRun(request: AgentRunRequest): AsyncGenerator<AgentRuntimeEvent> {
  if (request.signal.aborted) return;
  const hasTool = (name: string) => request.tools.some((tool) => tool.name === name);
  if (request.system === CRITIC_SYSTEM) {
    // The copy critic: offline, every draft passes.
    yield { type: "text", delta: "PASS" };
    yield { type: "step.finished" };
    yield { type: "done", text: "PASS", reason: "end_turn" };
    return;
  }
  if (hasTool("browser_activity_begin") && /\bSlot (?:Growth|Follow-up)\./.test(request.prompt)) {
    yield* growthRun(request);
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
    yield { type: "done", text, reason: "end_turn" };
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
    yield { type: "done", text: "Happy to help.", reason: "end_turn" };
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
    yield { type: "done", text: `Hello. ${note}`, reason: "end_turn" };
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
  // A working note between calls, as a model writes one: the chat folds it into the steps.
  yield { type: "text", delta: "The command ran; one look at the screen to be sure." };
  yield* callTool(request, "computer_observe", {});
  if (request.signal.aborted) return;
  const exitCode = /exit code: (-?\d+)/.exec(joinText(shellResult.parts))?.[1] ?? "unknown";
  const summary = `Ran a shell check (exit code ${exitCode}) and took a look at the screen.`;
  yield { type: "text", delta: summary };
  yield { type: "step.finished" };
  yield { type: "done", text: summary, reason: "end_turn" };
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
