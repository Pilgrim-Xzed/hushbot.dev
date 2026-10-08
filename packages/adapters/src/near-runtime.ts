import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { Inference } from "@hush/contracts";
import type { AgentRuntime } from "@hush/core";
import type { streamText } from "ai";
import * as z from "zod";
import { readBounded } from "./computer-control-client.js";
import { createModelRuntime } from "./model-runtime.js";

/** NEAR AI Cloud's OpenAI-compatible gateway. */
export const NEAR_AI_BASE_URL = "https://cloud-api.near.ai/v1";

const MODEL_LOOKUP_TIMEOUT_MS = 10_000;
const MAX_MODEL_LOOKUP_BYTES = 256 * 1024;

const ModelInfoSchema = z.looseObject({
  metadata: z.looseObject({ attestationSupported: z.boolean().optional() }),
});

/**
 * Whether NEAR AI serves this model inside TEEs, from its public model
 * metadata. NEAR also proxies external models that do not. Null when the
 * lookup couldn't tell (network error, timeout, non-OK status, or a body
 * that isn't model metadata).
 */
async function servedInTee(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch,
): Promise<boolean | null> {
  try {
    const response = await fetchImpl(`${baseUrl}/model/${encodeURIComponent(model)}`, {
      signal: AbortSignal.timeout(MODEL_LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const parsed = ModelInfoSchema.safeParse(
      JSON.parse(await readBounded(response, MAX_MODEL_LOOKUP_BYTES)),
    );
    return parsed.success ? parsed.data.metadata.attestationSupported === true : null;
  } catch {
    return null;
  }
}

export interface NearRuntimeOptions {
  /** NEAR AI Cloud API key; passed explicitly, never read from env. */
  apiKey: string;
  /** NEAR AI model id, e.g. "z-ai/glm-5.3-flash". */
  model: string;
  /** Defaults to the NEAR AI Cloud gateway. */
  baseUrl?: string;
  /** Upper bound on model <-> tool loop steps. */
  maxSteps?: number;
  /** Test seam; defaults to the real streamText. */
  streamTextImpl?: typeof streamText;
  /** Test seam for the model metadata lookup; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Refuse to run unless the model is confirmed private: the run yields one
   * error and never reaches the model. For Confidential bots.
   */
  privateOnly?: boolean;
}

/**
 * Model runtime backed by NEAR AI Cloud. Inference reads as confidential only
 * once NEAR's metadata confirms the model is served inside TEEs. The lookup
 * runs before a run, so construction stays offline; a definite answer is kept
 * for the life of the runtime, and a lookup that couldn't tell is retried on
 * the next run.
 */
export function createNearRuntime(options: NearRuntimeOptions): AgentRuntime {
  const baseUrl = options.baseUrl ?? NEAR_AI_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const provider = createOpenAICompatible({
    name: "near-ai",
    baseURL: baseUrl,
    apiKey: options.apiKey,
    // Screenshots travel as image parts in tool results (computer_observe).
    supportsMultiPartToolContent: true,
  });
  const runtime = createModelRuntime({
    model: provider(options.model),
    inference: "standard",
    maxSteps: options.maxSteps,
    streamTextImpl: options.streamTextImpl,
  });
  let inference: Inference = "standard";
  let lookup: Promise<boolean | null> | undefined;
  return {
    get inference() {
      return inference;
    },
    async *run(request) {
      lookup ??= servedInTee(baseUrl, options.model, fetchImpl).then((tee) => {
        if (tee === null) lookup = undefined;
        if (tee === true) inference = "confidential";
        return tee;
      });
      const tee = await lookup;
      if (options.privateOnly && tee !== true) {
        yield {
          type: "error",
          message:
            tee === null
              ? "Couldn't reach the private model. Try again."
              : "The configured model isn't private, so Confidential bots can't use it.",
        };
        return;
      }
      yield* runtime.run(request);
    },
  };
}
