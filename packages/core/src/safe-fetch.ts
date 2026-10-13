/**
 * The one way a job reads the public web: a GET that refuses anything
 * the URL policy refuses, pins the address it resolved, re-checks every
 * redirect, and caps size and time. The adapter in `@hush/adapters` is the
 * real one; tests script a fake. Errors carry no URL, host or body: a failed
 * fetch logs as a bare reason.
 */
export interface SafeFetchOptions {
  /** Bytes of body to keep; the rest is discarded and the body cut there. */
  maxBytes: number;
  /** Whole-request budget, redirects included. */
  timeoutMs: number;
}

export interface SafeFetchResult {
  status: number;
  /** Where the final response came from, after redirects. */
  finalUrl: string;
  text: string;
  /** The response's media type, lowercased, without parameters; empty when absent. */
  contentType: string;
}

/** A body read as bytes: an image, never decoded as text. */
export interface SafeFetchBytesResult {
  status: number;
  /** Where the final response came from, after redirects. */
  finalUrl: string;
  /** At most `maxBytes`; a longer body is cut there. */
  bytes: Uint8Array;
  /** The response's media type, lowercased, without parameters; empty when absent. */
  contentType: string;
}

export interface SafeFetch {
  /** Throws UnsafeUrlError for a refused destination and FetchFailedError for anything else. */
  fetchText(url: string, options: SafeFetchOptions): Promise<SafeFetchResult>;
  /**
   * The same read as `fetchText` (policy, pinning, redirects, caps and
   * errors) with the body kept as bytes. Optional: readers of text, and the
   * fakes that script them, leave it out; a caller without it reads nothing.
   */
  fetchBytes?(url: string, options: SafeFetchOptions): Promise<SafeFetchBytesResult>;
}

/** Redirect hops followed before giving up. */
export const SAFE_FETCH_REDIRECTS_MAX = 5;

/** The URL, or an address it resolves or redirects to, is outside what bots may fetch. */
export class UnsafeUrlError extends Error {
  constructor() {
    super("URL refused");
    this.name = "UnsafeUrlError";
  }
}

export type FetchFailure = "timeout" | "network" | "redirects" | "protocol";

/** A fetch that did not complete; `reason` is one bare word, never anything from the request. */
export class FetchFailedError extends Error {
  constructor(readonly reason: FetchFailure) {
    super(`Fetch failed: ${reason}`);
    this.name = "FetchFailedError";
  }
}

/** The media type of a Content-Type header, lowercased, without parameters. */
export function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}
