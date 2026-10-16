import type { Inference } from "@hush/contracts";
import type * as z from "zod";

/**
 * Provider-neutral model boundary. Real implementations (such as the Vercel
 * AI Gateway adapter) live outside core; tests use a deterministic scripted
 * runtime. The runtime owns the model <-> tool loop; tool execution itself is
 * delegated back through `executeTool`, so runtimes never touch computers or
 * repositories directly.
 */
export interface AgentRuntime {
  /**
   * "confidential" means the provider runs inference inside hardware
   * enclaves (TEEs). A property of the provider, not a verification result.
   */
  readonly inference: Inference;
  run(request: AgentRunRequest): AsyncIterable<AgentRuntimeEvent>;
}

export interface AgentRunRequest {
  runId: string;
  /** Stable instructions, first for provider prompt caching. */
  system: string;
  /** Prior conversation, oldest first. */
  history: AgentHistoryMessage[];
  /** The user message that started this run. */
  prompt: string;
  tools: AgentToolDef[];
  /**
   * This run's cap on model <-> tool loop steps; absent means the runtime's
   * own default. Runtimes without such a loop may ignore it.
   */
  maxSteps?: number;
  /**
   * How hard the model should think on each call; absent means the
   * provider's default. Runtimes without such a setting may ignore it.
   */
  reasoning?: "low" | "medium" | "high";
  executeTool(name: string, input: unknown): Promise<AgentToolResult>;
  signal: AbortSignal;
}

export interface AgentHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AgentToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  /**
   * Calling it ends the reply once that step finishes. Only a call that
   * succeeded does: after a failed one the model carries on.
   */
  endsTurn?: boolean;
}

export type AgentToolResultPart =
  | { type: "text"; text: string }
  | { type: "image"; base64: string; mediaType: string; width?: number; height?: number };

export interface AgentToolResult {
  parts: AgentToolResultPart[];
  isError?: boolean;
}

/**
 * Why a runtime's loop ended: the model ended its turn (a turn-ending tool
 * counts), its step budget cut it off mid tool use, the provider cut its
 * output short, or something else it reported as a finish.
 */
export type DoneReason = "end_turn" | "budget" | "length" | "other";

export type AgentRuntimeEvent =
  | { type: "text"; delta: string }
  | { type: "tool.called"; name: string; callId?: string }
  | {
      type: "tool.completed";
      name: string;
      callId?: string;
      outcome: "ok" | "error";
      durationMs: number;
      /**
       * Read after the run's signal aborted, the call had settled before it: what it returned
       * (an error too) is a step that finished, not one the stop cut short. Absent: not known to.
       */
      beforeAbort?: boolean;
    }
  /** The model finished a step: its prose so far is complete, tools follow or it is done. */
  | { type: "step.finished" }
  /**
   * Tokens in the model's context after a call: its input plus its output.
   * Optional; the latest one a run reports is what its reply records.
   */
  | { type: "usage"; contextTokens: number }
  /**
   * `text` is the whole reply, used only by runtimes that stream no deltas.
   * `reason` is why the loop ended; absent means the runtime ended its turn.
   */
  | { type: "done"; text: string; reason?: DoneReason }
  /**
   * `retryable` marks a transient provider failure (rate limit, outage,
   * network) that produced no output; the executor may run again.
   */
  | { type: "error"; message: string; retryable?: boolean };
