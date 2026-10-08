import type { AgentRuntime } from "@hush/core";
import type { streamText } from "ai";
import { createGateway } from "ai";
import { createModelRuntime } from "./model-runtime.js";

export interface GatewayRuntimeOptions {
  /** Vercel AI Gateway API key; passed explicitly, never read from env. */
  apiKey: string;
  /** Gateway model id, e.g. "anthropic/claude-sonnet-4.5". */
  model: string;
  /** Upper bound on model <-> tool loop steps. */
  maxSteps?: number;
  /** Test seam; defaults to the real streamText. */
  streamTextImpl?: typeof streamText;
}

/** Model runtime backed by the Vercel AI Gateway. */
export function createGatewayRuntime(options: GatewayRuntimeOptions): AgentRuntime {
  const gateway = createGateway({ apiKey: options.apiKey });
  return createModelRuntime({
    model: gateway(options.model),
    inference: "standard",
    maxSteps: options.maxSteps,
    streamTextImpl: options.streamTextImpl,
  });
}
