import type { ComputerSurface, Inference } from "@hush/contracts";
import type {
  AgentRunRequest,
  AgentRuntime,
  AgentToolResult,
  AgentToolResultPart,
} from "@hush/core";
import { computerToolTarget } from "@hush/core";
import type {
  LanguageModel,
  LanguageModelUsage,
  ModelMessage,
  StopCondition,
  Tool,
  ToolResultPart,
  ToolSet,
} from "ai";
import { APICallError, stepCountIs, streamText, tool } from "ai";

const DEFAULT_MAX_STEPS = 40;
/** Keep the current screen and its predecessor for before/after verification. */
const COMPUTER_SCREENSHOTS_PER_SURFACE = 2;

export interface ModelRuntimeOptions {
  /** The AI SDK model this runtime drives; providers construct it. */
  model: LanguageModel;
  /** Whether the provider runs this model inside hardware enclaves; set by the provider factory. */
  inference: Inference;
  /** Upper bound on model <-> tool loop steps, unless a request sets its own. */
  maxSteps?: number;
  /** Test seam; defaults to the real streamText. */
  streamTextImpl?: typeof streamText;
}

type ModelToolOutput = Awaited<ReturnType<NonNullable<Tool["toModelOutput"]>>>;

/**
 * Model runtime over any AI SDK language model. The SDK owns the multi-step
 * tool loop; every tool call is delegated back through `request.executeTool`,
 * so this adapter never touches computers or repositories. Provider factories
 * (the gateway) only construct the model. Retries are the executor's:
 * the SDK's own are off, and a transient provider failure is reported as a
 * retryable error rather than thrown.
 */
export function createModelRuntime(options: ModelRuntimeOptions): AgentRuntime {
  // The SDK exposes only a process-wide warning logger. Provider warning
  // details may contain request content, so Hush disables that logger.
  globalThis.AI_SDK_LOG_WARNINGS = false;
  const streamTextImpl = options.streamTextImpl ?? streamText;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;

  return {
    inference: options.inference,
    async *run(request) {
      const durations = new Map<string, number>();
      const budget = stepCountIs(request.maxSteps ?? maxSteps);
      const endsTurn = new Set(request.tools.filter((def) => def.endsTurn).map((def) => def.name));
      const result = streamTextImpl({
        model: options.model,
        system: request.system,
        messages: buildMessages(request),
        tools: buildTools(request, durations),
        prepareStep: ({ messages }) => ({ messages: trimComputerScreenshots(messages) }),
        stopWhen: endsTurn.size > 0 ? [budget, turnEnded(endsTurn)] : budget,
        ...(request.reasoning ? { reasoning: request.reasoning } : {}),
        abortSignal: request.signal,
        maxRetries: 0,
        // The SDK otherwise logs provider errors, which can carry prompts,
        // tool results and screenshot bytes. The stream below owns errors.
        onError: () => {},
      });

      const stepTexts: string[] = [];
      let text = "";
      try {
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-delta":
              if (part.text.length === 0) break;
              text += part.text;
              yield { type: "text" as const, delta: part.text };
              break;
            case "finish-step": {
              // Counts only: what the context holds after this call, never its content.
              const contextTokens = stepContextTokens(part.usage);
              if (contextTokens !== null) yield { type: "usage" as const, contextTokens };
              // Each step's narration is its own block; the executor closes it here.
              if (text.trim().length > 0) stepTexts.push(text.trim());
              text = "";
              yield { type: "step.finished" as const };
              break;
            }
            case "tool-call":
              yield { type: "tool.called" as const, name: part.toolName, callId: part.toolCallId };
              break;
            case "tool-result": {
              const output = part.output as AgentToolResult | undefined;
              yield {
                type: "tool.completed" as const,
                name: part.toolName,
                callId: part.toolCallId,
                outcome: output?.isError ? ("error" as const) : ("ok" as const),
                durationMs: takeDuration(durations, part.toolCallId),
              };
              break;
            }
            case "tool-error":
              yield {
                type: "tool.completed" as const,
                name: part.toolName,
                callId: part.toolCallId,
                outcome: "error" as const,
                durationMs: takeDuration(durations, part.toolCallId),
              };
              break;
            case "abort":
              return;
            case "error": {
              const error = part.error;
              if (isRetryable(error)) {
                yield { type: "error" as const, message: error.message, retryable: true };
                return;
              }
              throw error instanceof Error ? error : new Error(String(error));
            }
            case "finish": {
              const remainder = text.trim();
              yield {
                type: "done" as const,
                text: [...stepTexts, ...(remainder ? [remainder] : [])].join("\n\n"),
              };
              break;
            }
            default:
              break;
          }
        }
      } catch (error) {
        if (request.signal.aborted || isAbortError(error)) return;
        throw error;
      }
    },
  };
}

function buildMessages(request: AgentRunRequest): ModelMessage[] {
  return [
    ...request.history.map(
      (message): ModelMessage => ({ role: message.role, content: message.text }),
    ),
    { role: "user", content: request.prompt },
  ];
}

/**
 * Desktop loops otherwise resend every screen on every model call. Retain
 * two views per computer, replacing only older screenshot bytes; tool calls,
 * outcomes, verification notices, and images from other tools stay intact.
 * Never mutate the SDK's history or a result that the owner may still view.
 */
function trimComputerScreenshots(messages: ModelMessage[]): ModelMessage[] {
  const targets = new Map<string, { name: string; surface: ComputerSurface }>();
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (
        part.type === "tool-call" &&
        (part.toolName === "computer_observe" || part.toolName === "computer_act")
      ) {
        targets.set(part.toolCallId, {
          name: part.toolName,
          surface: computerToolTarget(part.input),
        });
      }
    }
  }
  const counts: Record<ComputerSurface, number> = { own: 0, local: 0 };
  const trimResult = (part: ToolResultPart): ToolResultPart => {
    const target = targets.get(part.toolCallId);
    if (!target || target.name !== part.toolName || part.output.type !== "content") return part;
    let changed = false;
    const value = part.output.value
      .toReversed()
      .map((content) => {
        if (content.type !== "file" || !content.mediaType.startsWith("image/")) return content;
        counts[target.surface] += 1;
        if (counts[target.surface] <= COMPUTER_SCREENSHOTS_PER_SURFACE) return content;
        changed = true;
        return {
          type: "text" as const,
          text: "Earlier screenshot omitted; use the latest screenshots of this computer.",
        };
      })
      .reverse();
    return changed ? { ...part, output: { ...part.output, value } } : part;
  };
  return messages
    .toReversed()
    .map((message): ModelMessage => {
      if (message.role !== "tool" && message.role !== "assistant") return message;
      if (typeof message.content === "string") return message;
      return {
        ...message,
        content: message.content
          .toReversed()
          .map((part) => (part.type === "tool-result" ? trimResult(part) : part))
          .reverse(),
      } as ModelMessage;
    })
    .reverse();
}

function buildTools(request: AgentRunRequest, durations: Map<string, number>): ToolSet {
  const tools: ToolSet = {};
  for (const def of request.tools) {
    tools[def.name] = tool({
      description: def.description,
      inputSchema: def.inputSchema,
      execute: async (input, { toolCallId }) => {
        const startedAt = Date.now();
        try {
          return await request.executeTool(def.name, input);
        } finally {
          durations.set(toolCallId, Date.now() - startedAt);
        }
      },
      toModelOutput: ({ output }) => toModelOutput(output),
    });
  }
  return tools;
}

/**
 * Ends the loop after a step in which a turn-ending tool succeeded. Unlike the
 * SDK's `hasToolCall`, a failed call lets the model carry on, as its error
 * text tells it to.
 */
function turnEnded(names: ReadonlySet<string>): StopCondition<ToolSet> {
  return ({ steps }) =>
    steps
      .at(-1)
      ?.toolResults.some(
        (result) =>
          names.has(result.toolName) && !(result.output as AgentToolResult | undefined)?.isError,
      ) ?? false;
}

/** Converts a core tool result into what the model sees. */
function toModelOutput(result: AgentToolResult): ModelToolOutput {
  const text = joinText(result.parts);
  if (result.isError) {
    return { type: "error-text", value: text.length > 0 ? text : "Tool failed." };
  }
  if (result.parts.some((part) => part.type === "image")) {
    return {
      type: "content",
      value: result.parts.map((part) =>
        part.type === "text"
          ? { type: "text" as const, text: part.text }
          : {
              type: "file" as const,
              mediaType: part.mediaType,
              data: { type: "data" as const, data: part.base64 },
            },
      ),
    };
  }
  return { type: "text", value: text };
}

function joinText(parts: readonly AgentToolResultPart[]): string {
  return parts
    .filter((part): part is Extract<AgentToolResultPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/** A step's input plus output tokens; null when the provider reported neither. */
function stepContextTokens(
  usage: Pick<LanguageModelUsage, "inputTokens" | "outputTokens"> | undefined,
): number | null {
  const counts = [usage?.inputTokens, usage?.outputTokens].filter(
    (count): count is number => Number.isSafeInteger(count) && (count as number) >= 0,
  );
  return counts.length > 0 ? counts.reduce((sum, count) => sum + count, 0) : null;
}

function takeDuration(durations: Map<string, number>, toolCallId: string): number {
  const duration = durations.get(toolCallId) ?? 0;
  durations.delete(toolCallId);
  return duration;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** The marker on every Vercel AI Gateway error; `ai` does not export the class itself. */
const GATEWAY_ERROR = Symbol.for("vercel.ai.gateway.error");

/**
 * A provider failure worth another call: what the SDK marks retryable
 * (network failures included), a rate limit, or a server-side error. The
 * gateway wraps every failure in its own error, already marked retryable for
 * timeouts, rate limits, server errors and network failures.
 */
function isRetryable(error: unknown): error is Error {
  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    return error.isRetryable || status === 429 || (status !== undefined && status >= 500);
  }
  return (
    error instanceof Error &&
    (error as Error & Record<symbol, unknown>)[GATEWAY_ERROR] === true &&
    (error as Error & { isRetryable?: unknown }).isRetryable === true
  );
}
