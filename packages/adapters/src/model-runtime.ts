import type { ComputerSurface, Inference } from "@hush/contracts";
import { STEP_BUDGET_NOTICE } from "@hush/contracts";
import type {
  AgentRunRequest,
  AgentRuntime,
  AgentToolResult,
  AgentToolResultPart,
  DoneReason,
} from "@hush/core";
import { computerToolTarget } from "@hush/core";
import type {
  FinishReason,
  LanguageModel,
  LanguageModelUsage,
  ModelMessage,
  StopCondition,
  Tool,
  ToolCallRepairFunction,
  ToolResultPart,
  ToolSet,
} from "ai";
import { APICallError, InvalidToolInputError, stepCountIs, streamText, tool } from "ai";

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

/** A call the SDK started, with how it settled once it has; its tool name only, never its input. */
interface UnreportedCall {
  name: string;
  settled: Promise<{ isError: boolean; durationMs: number }>;
}

/** What the runtime tracks of a run's calls: ids and names only, never inputs or results. */
interface CallLedger {
  /** Calls the SDK started, until their tool-result or tool-error part passes through. */
  unreported: Map<string, UnreportedCall>;
  /** Calls that settled before the request's signal aborted, until they are reported. */
  settledBeforeAbort: Set<string>;
}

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
      /**
       * An abort can close the stream while calls still run, so each carries its own settlement;
       * and one that settled before the abort may be read only after it.
       */
      const ledger: CallLedger = { unreported: new Map(), settledBeforeAbort: new Set() };
      const { unreported } = ledger;
      /** Calls whose tool-call part passed through: the abort can drop a part still on its way. */
      const announced = new Set<string>();
      /**
       * Read after the abort, a call that settled before it says so: what it returned (an error
       * too) is a step that finished, not one the stop cut short.
       */
      const settledEarly = (callId: string) =>
        ledger.settledBeforeAbort.delete(callId) && request.signal.aborted
          ? { beforeAbort: true as const }
          : {};
      const budgetSteps = request.maxSteps ?? maxSteps;
      const budget = stepCountIs(budgetSteps);
      const endsTurn = new Set(request.tools.filter((def) => def.endsTurn).map((def) => def.name));
      const result = streamTextImpl({
        model: options.model,
        system: request.system,
        messages: buildMessages(request),
        tools: buildTools(request, durations, ledger),
        // Each step's messages are prepared afresh: older screenshots give
        // way, and the last steps carry the remaining budget.
        prepareStep: ({ messages, stepNumber }) => ({
          messages: withBudgetNotice(
            trimComputerScreenshots(messages),
            budgetSteps - (stepNumber ?? 0),
          ),
        }),
        stopWhen: endsTurn.size > 0 ? [budget, turnEnded(endsTurn)] : budget,
        repairToolCall: repairJsonStrings(request),
        ...(request.reasoning ? { reasoning: request.reasoning } : {}),
        abortSignal: request.signal,
        maxRetries: 0,
        // The SDK otherwise logs provider errors, which can carry prompts,
        // tool results and screenshot bytes. The stream below owns errors.
        onError: () => {},
      });

      const stepTexts: string[] = [];
      let text = "";
      // Why the loop ends: steps finished against the budget, and whether a turn-ending tool succeeded.
      // (Not named `turnEnded`: that module function builds stopWhen above, and a `let` would shadow it.)
      let steps = 0;
      let endedTurn = false;
      /**
       * Reports every call still out, in the order they settle; the runtime ends only once all
       * have. Each leaves `unreported` only once it settled, so a consumer that stops reading
       * mid-drain still waits for the rest (the `finally` below).
       */
      const drain = async function* () {
        while (unreported.size > 0) {
          const [callId, result] = await Promise.race(
            [...unreported].map(([id, call]) =>
              call.settled.then((settled) => [id, settled] as const),
            ),
          );
          const call = unreported.get(callId);
          unreported.delete(callId);
          durations.delete(callId);
          if (!call) continue;
          // Its tool-call part was dropped with the stream, but the call ran: it is announced.
          if (!announced.has(callId))
            yield { type: "tool.called" as const, name: call.name, callId };
          yield {
            type: "tool.completed" as const,
            name: call.name,
            callId,
            outcome: result.isError ? ("error" as const) : ("ok" as const),
            durationMs: result.durationMs,
            ...settledEarly(callId),
          };
        }
      };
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
              steps += 1;
              yield { type: "step.finished" as const };
              break;
            }
            case "tool-call":
              announced.add(part.toolCallId);
              yield { type: "tool.called" as const, name: part.toolName, callId: part.toolCallId };
              break;
            case "tool-result": {
              unreported.delete(part.toolCallId);
              const output = part.output as AgentToolResult | undefined;
              if (endsTurn.has(part.toolName) && !output?.isError) endedTurn = true;
              yield {
                type: "tool.completed" as const,
                name: part.toolName,
                callId: part.toolCallId,
                outcome: output?.isError ? ("error" as const) : ("ok" as const),
                durationMs: takeDuration(durations, part.toolCallId),
                ...settledEarly(part.toolCallId),
              };
              break;
            }
            case "tool-error":
              unreported.delete(part.toolCallId);
              yield {
                type: "tool.completed" as const,
                name: part.toolName,
                callId: part.toolCallId,
                outcome: "error" as const,
                durationMs: takeDuration(durations, part.toolCallId),
                ...settledEarly(part.toolCallId),
              };
              break;
            case "abort":
              yield* drain();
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
                reason: doneReason(part.finishReason, { steps, budget: budgetSteps, endedTurn }),
              };
              break;
            }
            default:
              break;
          }
        }
      } catch (error) {
        if (request.signal.aborted || isAbortError(error)) {
          yield* drain();
          return;
        }
        throw error;
      } finally {
        // A consumer that closes the runtime after an abort (it stopped reading mid-step, or a
        // write of its own failed) still waits here, without a word, for every call the SDK left
        // running: the runtime never ends while one of them does.
        if (request.signal.aborted && unreported.size > 0) {
          await Promise.all([...unreported.values()].map((call) => call.settled));
        }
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

/** The note the model reads while its last STEP_BUDGET_NOTICE steps run. */
export function budgetNotice(remaining: number): string {
  return `Budget: ${remaining} model ${remaining === 1 ? "step" : "steps"} left, this one included. Finish or record what you started, save your notes, then end your reply.`;
}

/**
 * The remaining budget, said once per step on the message the model reads
 * last, from STEP_BUDGET_NOTICE steps before the end: a model otherwise learns
 * of its budget only by being cut off. Prepared messages are never persisted,
 * so the note stays out of history. The last message is a tool result (its
 * output gains a text part), the prompt (its text gains a line) or, failing
 * both, a user turn of its own.
 */
function withBudgetNotice(messages: ModelMessage[], remaining: number): ModelMessage[] {
  if (!(remaining >= 1 && remaining <= STEP_BUDGET_NOTICE)) return messages;
  const note = budgetNotice(remaining);
  const last = messages.at(-1);
  if (!last) return messages;
  if (last.role === "tool") {
    const parts = last.content;
    const index = parts.findLastIndex((part) => part.type === "tool-result");
    const part = index === -1 ? undefined : parts[index];
    if (part && part.type === "tool-result") {
      const output = part.output;
      const value =
        output.type === "content"
          ? { ...output, value: [...output.value, { type: "text" as const, text: note }] }
          : output.type === "text"
            ? {
                type: "content" as const,
                value: [
                  { type: "text" as const, text: output.value },
                  { type: "text" as const, text: note },
                ],
              }
            : null;
      if (value) {
        const content = parts.toSpliced(index, 1, { ...part, output: value });
        return [...messages.slice(0, -1), { ...last, content } as ModelMessage];
      }
    }
  } else if (last.role === "user") {
    const content =
      typeof last.content === "string"
        ? `${last.content}\n\n${note}`
        : [...last.content, { type: "text" as const, text: note }];
    return [...messages.slice(0, -1), { ...last, content } as ModelMessage];
  }
  return [...messages, { role: "user", content: note }];
}

function buildTools(
  request: AgentRunRequest,
  durations: Map<string, number>,
  ledger: CallLedger,
): ToolSet {
  const tools: ToolSet = {};
  for (const def of request.tools) {
    tools[def.name] = tool({
      description: def.description,
      inputSchema: def.inputSchema,
      execute: async (input, { toolCallId }) => {
        const startedAt = Date.now();
        const call = request.executeTool(def.name, input);
        // Whether it settled before the abort, noted before the SDK reads its result.
        const settled = (isError: boolean) => {
          if (!request.signal.aborted) ledger.settledBeforeAbort.add(toolCallId);
          return { isError, durationMs: Date.now() - startedAt };
        };
        // Noted before it settles: an abort can close the stream while this call still runs.
        ledger.unreported.set(toolCallId, {
          name: def.name,
          settled: call.then(
            (output) => settled(Boolean(output.isError)),
            () => settled(true),
          ),
        });
        try {
          return await call;
        } finally {
          durations.set(toolCallId, Date.now() - startedAt);
        }
      },
      toModelOutput: ({ output }) => toModelOutput(output),
    });
  }
  return tools;
}

/** Enough for an argument nested a few objects deep; a schema rarely goes further. */
const JSON_STRING_REPAIRS_MAX = 4;

/**
 * Some models send an object or array argument as JSON text, as in
 * {"card": "{\"type\":\"brief\",…}"}, and send it the same way again after
 * the error. A call that failed its schema has each string decoded where the
 * schema wanted an object or array, and is offered again: the SDK validates
 * it afresh, so what is still wrong (a field too long) is what the model
 * reads next, not the string. Nothing about the call is logged.
 */
function repairJsonStrings(request: AgentRunRequest): ToolCallRepairFunction<ToolSet> {
  return async ({ toolCall, error }) => {
    if (!InvalidToolInputError.isInstance(error)) return null;
    const def = request.tools.find((candidate) => candidate.name === toolCall.toolName);
    if (!def) return null;
    let input: unknown;
    try {
      input = JSON.parse(toolCall.input);
    } catch {
      return null;
    }
    let repaired = false;
    for (let round = 0; round < JSON_STRING_REPAIRS_MAX; round += 1) {
      const result = await def.inputSchema.safeParseAsync(input);
      if (result.success) break;
      let decodedAny = false;
      for (const issue of result.error.issues) {
        if (
          issue.code !== "invalid_type" ||
          !(issue.expected === "object" || issue.expected === "array")
        )
          continue;
        const decoded = decodeJsonText(valueAt(input, issue.path));
        if (decoded === undefined || Array.isArray(decoded) !== (issue.expected === "array"))
          continue;
        input = withValueAt(input, issue.path, decoded);
        decodedAny = true;
      }
      if (!decodedAny) break;
      repaired = true;
    }
    return repaired ? { ...toolCall, input: JSON.stringify(input) } : null;
  };
}

/** The object or array a string holds as JSON text; undefined for anything else. */
function decodeJsonText(value: unknown): object | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

/** A copy of `value` with `path` set to `next`; the input it came from stays as it was. */
function withValueAt(value: unknown, path: readonly PropertyKey[], next: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return next;
  if (Array.isArray(value)) {
    return value.map((item, index) => (index === key ? withValueAt(item, rest, next) : item));
  }
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<PropertyKey, unknown>;
  return { ...record, [key]: withValueAt(record[key], rest, next) };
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

/**
 * Why the loop ended. The SDK's `finish` carries the last step's reason, so a
 * budget stop after a tool step reads `tool-calls` like a turn-ending tool's
 * stop does: the step count and the turn-ending flag tell them apart.
 */
function doneReason(
  finishReason: FinishReason,
  loop: { steps: number; budget: number; endedTurn: boolean },
): DoneReason {
  if (loop.endedTurn) return "end_turn";
  switch (finishReason) {
    case "stop":
      return "end_turn";
    case "length":
      return "length";
    case "tool-calls":
      return loop.steps >= loop.budget ? "budget" : "other";
    default:
      return "other";
  }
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
