import type { DeliveryFailure } from "@hush/contracts";
import { CONNECTION_SCOPE_MAX_LENGTH, CONNECTION_SCOPES_MAX } from "@hush/contracts";
import { DeliveryError } from "@hush/core";
import type * as z from "zod";
import { deliveryFailureForStatus, parseJson } from "../publisher-http.js";

/**
 * Shared by every OAuth client: one guarded token request and the small
 * helpers around it. The grant and client shapes are core's (`OAuthGrant`,
 * `OAuthClient`), and every failure is core's DeliveryError with a fixed
 * reason. Nothing here logs; no thrown message ever carries a token, a code,
 * a client secret or the provider's own words.
 */
export const OAUTH_TIMEOUT_MS = 15_000;
const BODY_MAX_BYTES = 1_000_000;

export function requireText(value: string | undefined, what: string): string {
  if (!value?.trim()) throw new Error(`${what} is required`);
  return value.trim();
}
export function requireHttpUrl(value: string | undefined, what: string): string {
  const text = requireText(value, what);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${what} must be an http(s) URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`${what} must be an http(s) URL`);
  return text;
}

export function buildUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

export function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

export function expiresIn(now: number, seconds: number | undefined): Date | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return new Date(now + seconds * 1000);
}

/** The provider's granted scopes, clamped to what a Connection row may hold; the requested ones when it names none. */
export function grantedScopes(scope: string | undefined, requested: readonly string[]): string[] {
  const found = (scope ?? "")
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= CONNECTION_SCOPE_MAX_LENGTH);
  return (found.length > 0 ? found : [...requested]).slice(0, CONNECTION_SCOPES_MAX);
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
      if (size > BODY_MAX_BYTES) {
        await reader.cancel();
        throw new DeliveryError("provider");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * A token endpoint's 400 is `invalid_grant`: a spent code or a revoked
 * refresh token, so "auth" and the owner reconnects. Every other status maps
 * as any provider call does.
 */
export function failureForStatus(response: Response): DeliveryFailure {
  if (response.status === 400) return "auth";
  return deliveryFailureForStatus(response.status, response.headers) ?? "provider";
}

export interface ProviderRequest {
  url: string;
  method?: "POST" | "DELETE" | "GET";
  headers?: Record<string, string>;
  /** Sent as application/x-www-form-urlencoded. */
  form?: Record<string, string>;
  /** Sent as application/json. */
  json?: unknown;
}

/**
 * One guarded call: a deadline, no redirects (a token must never follow a
 * Location elsewhere), a body cap, and every outcome mapped to a fixed
 * reason. The response body is parsed through `schema` and otherwise dropped.
 */
export async function providerRequest<T>(
  fetcher: typeof fetch,
  request: ProviderRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...request.headers };
  let body: string | undefined;
  if (request.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(request.form).toString();
  } else if (request.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(request.json);
  }
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: request.method ?? "POST",
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      redirect: "error",
    });
  } catch {
    throw new DeliveryError("network");
  }
  if (!response.ok) throw new DeliveryError(failureForStatus(response));
  let text: string;
  try {
    text = await responseText(response);
  } catch (error) {
    throw error instanceof DeliveryError ? error : new DeliveryError("network");
  }
  return parseJson(schema, text);
}
