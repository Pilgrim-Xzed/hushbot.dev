import type { ModelOption } from "@hush/contracts";
import { ModelOptionSchema } from "@hush/contracts";
import type { AgentRuntime } from "@hush/core";
import type { streamText } from "ai";
import { createGateway } from "ai";
import { readBounded } from "./computer-control-client.js";
import type { ModelProviderOptions } from "./model-runtime.js";
import { createModelRuntime } from "./model-runtime.js";

/** The gateway's public model catalog: names and context windows, no key needed. */
export const GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";
/** The catalog is ~0.5 MB; anything far past that is not the catalog. */
const GATEWAY_MODELS_MAX_BYTES = 4 * 1024 * 1024;
const GATEWAY_MODELS_TIMEOUT_MS = 3_000;

/**
 * Sent with every gateway call: the gateway then routes it only to providers
 * under a zero-data-retention agreement, and refuses a model that has none.
 * The privacy policy (apps/site/privacy.html#models) promises this.
 */
export const GATEWAY_ZERO_DATA_RETENTION: ModelProviderOptions = {
  gateway: { zeroDataRetention: true },
};

export interface GatewayRuntimeOptions {
  /** Vercel AI Gateway API key; passed explicitly, never read from env. */
  apiKey: string;
  /** Gateway model id, e.g. "xiaomi/mimo-v2.6-pro". */
  model: string;
  /** Upper bound on model <-> tool loop steps. */
  maxSteps?: number;
  /** Test seam; defaults to the real streamText. */
  streamTextImpl?: typeof streamText;
  /** Test seam for the gateway's HTTP calls; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/** Model runtime backed by the Vercel AI Gateway. */
export function createGatewayRuntime(options: GatewayRuntimeOptions): AgentRuntime {
  const gateway = createGateway({ apiKey: options.apiKey, fetch: options.fetchImpl });
  return createModelRuntime({
    model: gateway(options.model),
    inference: "standard",
    providerOptions: GATEWAY_ZERO_DATA_RETENTION,
    maxSteps: options.maxSteps,
    streamTextImpl: options.streamTextImpl,
  });
}

export interface GatewayModelsOptions {
  /** Test seam; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** How long the whole read may take before every model falls back to its id. */
  timeoutMs?: number;
}

/**
 * Display names and context windows for `ids`, in that order, from the
 * gateway's public catalog. Unauthenticated: no key or other secret is sent.
 * Never fails: a model the catalog lacks, or any failure to read it, leaves
 * that model named by its id with an unknown context window.
 */
export async function fetchGatewayModels(
  ids: readonly string[],
  options: GatewayModelsOptions = {},
): Promise<ModelOption[]> {
  if (ids.length === 0) return [];
  const fetchImpl = options.fetchImpl ?? fetch;
  let catalog = new Map<string, unknown>();
  try {
    const response = await fetchImpl(GATEWAY_MODELS_URL, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? GATEWAY_MODELS_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
    } else {
      catalog = catalogEntries(JSON.parse(await readBounded(response, GATEWAY_MODELS_MAX_BYTES)));
    }
  } catch {
    // Unreachable, slow, oversized or malformed: every model keeps its id.
  }
  return ids.map((id) => modelOption(id, catalog.get(id)));
}

/** The catalog's entries by id; anything not shaped like one is skipped. */
function catalogEntries(payload: unknown): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return entries;
  for (const entry of data) {
    const id = (entry as { id?: unknown } | null)?.id;
    if (typeof id === "string" && !entries.has(id)) entries.set(id, entry);
  }
  return entries;
}

function modelOption(id: string, entry: unknown): ModelOption {
  const { name, context_window: contextWindow } = (entry ?? {}) as {
    name?: unknown;
    context_window?: unknown;
  };
  const named = ModelOptionSchema.shape.name.safeParse(
    typeof name === "string" ? name.trim() : undefined,
  );
  const sized = ModelOptionSchema.shape.contextWindow.safeParse(contextWindow);
  return {
    id,
    name: named.success ? named.data : id,
    contextWindow: sized.success ? sized.data : null,
  };
}
