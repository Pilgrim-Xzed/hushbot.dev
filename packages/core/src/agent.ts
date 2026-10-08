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
}

export type AgentToolResultPart =
  | { type: "text"; text: string }
  | { type: "image"; base64: string; mediaType: string; width?: number; height?: number };

export interface AgentToolResult {
  parts: AgentToolResultPart[];
  isError?: boolean;
}

export type AgentRuntimeEvent =
  | { type: "text"; delta: string }
  | { type: "tool.called"; name: string; callId?: string }
  | {
      type: "tool.completed";
      name: string;
      callId?: string;
      outcome: "ok" | "error";
      durationMs: number;
    }
  | { type: "done"; text: string }
  | { type: "error"; message: string };
