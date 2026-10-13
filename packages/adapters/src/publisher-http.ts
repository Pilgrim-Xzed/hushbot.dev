import { createHash } from "node:crypto";
import type { DeliveryFailure } from "@hush/contracts";
import type { ConnectionTokenBlob, SafeFetch } from "@hush/core";
import { DeliveryError, parseAllowedUrl } from "@hush/core";
import type * as z from "zod";

/**
 * What every publisher shares: one guarded request helper that maps
 * transport and status failures to fixed reason codes, a bounded in-process
 * receipt cache that makes retries idempotent, and the liveness check of a
 * published page over the SSRF-guarded SafeFetch. Tokens are read through
 * core's `readConnectionToken`. Nothing here logs, and no error carries a
 * URL, a header or a body.
 */
export const PROVIDER_TIMEOUT_MS = 15_000;
export const PROVIDER_BODY_MAX_BYTES = 2_000_000;
export const VERIFY_PAGE_BYTES = 256 * 1024;
export const VERIFY_PAGE_TIMEOUT_MS = 10_000;
const RECEIPTS_MAX = 1000;

/** The blob's `target` as an https URL the url policy allows, with no trailing slash. */
export function siteOrigin(blob: ConnectionTokenBlob): string {
  const parsed = blob.target ? parseAllowedUrl(blob.target) : null;
  if (parsed?.protocol !== "https:") throw new DeliveryError("auth");
  return parsed.href.replace(/\/+$/, "");
}

export type ProviderMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PublisherRequest {
  method: ProviderMethod;
  url: string;
  headers: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
}

export interface ProviderResponse {
  status: number;
  headers: Headers;
  text: string;
}

async function responseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > PROVIDER_BODY_MAX_BYTES) {
        await reader.cancel();
        throw new DeliveryError("provider");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** One request to a provider; anything short of a response is "network". The status is the caller's to judge. */
export async function providerFetch(
  fetcher: typeof fetch,
  request: PublisherRequest,
): Promise<ProviderResponse> {
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: request.method,
      headers: {
        ...request.headers,
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      redirect: "error",
    });
  } catch {
    throw new DeliveryError("network");
  }
  let text: string;
  try {
    text = await responseText(response);
  } catch (error) {
    // The body cap is the provider's fault; a stream that dies or times out is the network's.
    throw error instanceof DeliveryError ? error : new DeliveryError("network");
  }
  return { status: response.status, headers: response.headers, text };
}

/** The fixed failure a status stands for, or null for a 2xx. */
export function deliveryFailureForStatus(
  status: number,
  headers?: Headers,
): DeliveryFailure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 429) return "rate_limit";
  // GitHub answers a spent quota with 403 and an empty remaining count.
  if (status === 403 && headers?.get("x-ratelimit-remaining") === "0") return "rate_limit";
  if (status === 401 || status === 403) return "auth";
  return "provider";
}

/** Throws the failure a non-2xx status stands for. */
export function expectOk(response: ProviderResponse): ProviderResponse {
  const failure = deliveryFailureForStatus(response.status, response.headers);
  if (failure) throw new DeliveryError(failure);
  return response;
}

/** Parses JSON against a schema; a body the schema refuses is a provider failure, never echoed. */
export function parseJson<T>(schema: z.ZodType<T>, text: string): T {
  let raw: unknown;
  try {
    raw = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    throw new DeliveryError("provider");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new DeliveryError("provider");
  return parsed.data;
}

/** A 2xx JSON response parsed against `schema`; every other outcome is a DeliveryError. */
export async function providerJson<T>(
  fetcher: typeof fetch,
  request: PublisherRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = expectOk(await providerFetch(fetcher, request));
  return parseJson(schema, response.text);
}

/**
 * Receipts of writes already made, by idempotency key, so a retried job
 * never posts twice from one process. Only successes are kept: a failed
 * attempt leaves the key free for the retry. The key stands alone — core
 * derives it from the item, and a connection's SecretRef changes on every
 * token refresh, so scoping by ref would forget the write.
 */
export interface Receipts<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
}

export function createReceipts<T>(max = RECEIPTS_MAX): Receipts<T> {
  const entries = new Map<string, T>();
  return {
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function base64Url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

/** Whether the text links somewhere, which some networks price differently. */
export function containsUrl(text: string): boolean {
  return /https?:\/\/\S+/i.test(text);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
};

/** The character a numeric entity names, or the entity text when it names none. */
function codePoint(text: string, code: number): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : text;
}

/** A page's <title> as one line of plain text. */
function cleanTitle(raw: string): string {
  return raw
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
      const lower = code.toLowerCase();
      if (lower.startsWith("#x")) return codePoint(match, Number.parseInt(lower.slice(2), 16));
      if (lower.startsWith("#")) return codePoint(match, Number(lower.slice(1)));
      return ENTITIES[lower] ?? match;
    })
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export interface PageState {
  state: "live" | "missing" | "unknown";
  title?: string;
}

/**
 * Whether a published page answers on the owner's site, over the guarded
 * fetch: 2xx is live (with its <title>), 404 and 410 are missing, anything
 * else — including a refused URL — is unknown.
 */
export async function verifyPublishedUrl(fetcher: SafeFetch, url: string): Promise<PageState> {
  if (!parseAllowedUrl(url)) return { state: "unknown" };
  try {
    const result = await fetcher.fetchText(url, {
      maxBytes: VERIFY_PAGE_BYTES,
      timeoutMs: VERIFY_PAGE_TIMEOUT_MS,
    });
    if (result.status === 404 || result.status === 410) return { state: "missing" };
    if (result.status < 200 || result.status >= 300) return { state: "unknown" };
    const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(result.text);
    const title = match?.[1] ? cleanTitle(match[1]) : "";
    return title ? { state: "live", title } : { state: "live" };
  } catch {
    return { state: "unknown" };
  }
}
