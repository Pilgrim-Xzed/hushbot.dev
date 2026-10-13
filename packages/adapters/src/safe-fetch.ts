import { lookup as dnsLookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { TextDecoder } from "node:util";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type {
  SafeFetch,
  SafeFetchBytesResult,
  SafeFetchOptions,
  SafeFetchResult,
} from "@hush/core";
import {
  FetchFailedError,
  isPublicAddress,
  mediaType,
  parseAllowedUrl,
  SAFE_FETCH_REDIRECTS_MAX,
  UnsafeUrlError,
  urlHost,
} from "@hush/core";

/**
 * The real SafeFetch: resolves a name once, refuses it unless every address
 * is public, then connects to that one address (TLS still verifies the
 * name) so a resolver cannot swap in a private one mid-request. Each
 * redirect goes through the same gate. Bodies are read up to `maxBytes`
 * and the connection dropped; the whole exchange shares one deadline. Text
 * and bytes ride the same exchange and differ only in how the body is
 * handed back. Errors name a reason, never the URL.
 */
export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Every address a name resolves to; the default asks the system resolver. */
export type AddressLookup = (hostname: string) => Promise<ResolvedAddress[]>;

export interface RawResponse {
  status: number;
  headers: Record<string, string | undefined>;
  /** The body as received, decompressed, cut at `maxBytes`. */
  body: Uint8Array;
}

export interface TransportOptions {
  maxBytes: number;
  /** Epoch milliseconds the exchange must finish by. */
  deadline: number;
  userAgent: string;
}

/** One GET to `address`, presenting `url`'s host; the default rides node:http(s). */
export type Transport = (
  url: URL,
  address: ResolvedAddress,
  options: TransportOptions,
) => Promise<RawResponse>;

export interface SafeFetchAdapterOptions {
  lookup?: AddressLookup;
  transport?: Transport;
  userAgent?: string;
}

export const SAFE_FETCH_USER_AGENT = "hush-measure/1";
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const ACCEPT =
  "text/html, application/xhtml+xml, application/json, text/plain, application/xml;q=0.9, */*;q=0.5";

export const systemLookup: AddressLookup = async (hostname) => {
  const found = await dnsLookup(hostname, { all: true, verbatim: true });
  return found
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({ address: entry.address, family: entry.family as 4 | 6 }));
};

/** The charset a Content-Type names, when TextDecoder knows it; UTF-8 otherwise. */
function decoderFor(contentType: string | undefined): TextDecoder {
  const match = /charset=["']?([\w.:-]+)/i.exec(contentType ?? "");
  try {
    return new TextDecoder(match?.[1] ?? "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
}

/** A body as text, in the charset its Content-Type declares. */
export function decodeBody(body: Uint8Array, contentType: string | undefined): string {
  return decoderFor(contentType).decode(body);
}

function decompressor(encoding: string | undefined) {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return createGunzip();
    case "deflate":
      return createInflate();
    case "br":
      return createBrotliDecompress();
    default:
      return null;
  }
}

export const nodeTransport: Transport = (url, address, options) =>
  new Promise<RawResponse>((resolve, reject) => {
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) {
      reject(new FetchFailedError("timeout"));
      return;
    }
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const fail = (reason: "timeout" | "network") =>
      settle(() => reject(new FetchFailedError(reason)));
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(url, {
      method: "GET",
      headers: {
        accept: ACCEPT,
        "accept-encoding": "gzip, deflate, br",
        "user-agent": options.userAgent,
      },
      // The pinned address, whichever way the socket asks for it.
      lookup: (_hostname, lookupOptions, callback) => {
        const cb = callback as (...args: unknown[]) => void;
        if (lookupOptions.all) cb(null, [{ address: address.address, family: address.family }]);
        else cb(null, address.address, address.family);
      },
    });
    const timer = setTimeout(() => {
      fail("timeout");
      request.destroy();
    }, remaining);
    request.on("error", () => fail("network"));
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      let received = 0;
      const finish = () => {
        const bytes = new Uint8Array(Buffer.concat(chunks));
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(response.headers)) {
          headers[name] = Array.isArray(value) ? value[0] : value;
        }
        settle(() => resolve({ status: response.statusCode ?? 0, headers, body: bytes }));
      };
      const inflater = decompressor(response.headers["content-encoding"]);
      const body = inflater ? response.pipe(inflater) : response;
      body.on("data", (chunk: Buffer) => {
        if (settled) return;
        const room = options.maxBytes - received;
        if (chunk.length >= room) {
          chunks.push(chunk.subarray(0, room));
          received += room;
          // Enough read: drop the rest of the body and the connection with it.
          finish();
          response.destroy();
          return;
        }
        chunks.push(chunk);
        received += chunk.length;
      });
      body.on("end", finish);
      body.on("error", () => fail("network"));
      response.on("error", () => fail("network"));
    });
    request.end();
  });

/** The one address to connect to, after every resolved address passed the policy. */
async function resolvePublic(url: URL, lookup: AddressLookup): Promise<ResolvedAddress> {
  const host = urlHost(url);
  const literal = isIP(host);
  if (literal === 4 || literal === 6) return { address: host, family: literal };
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new FetchFailedError("network");
  }
  const first = addresses[0];
  if (!first) throw new FetchFailedError("network");
  // A name that answers with any private address is refused outright: a
  // resolver may hand out the public one first and the private one next.
  if (!addresses.every((entry) => isPublicAddress(entry.address))) throw new UnsafeUrlError();
  return first;
}

export function createSafeFetch(
  options: SafeFetchAdapterOptions = {},
): SafeFetch & Required<Pick<SafeFetch, "fetchBytes">> {
  const lookup = options.lookup ?? systemLookup;
  const transport = options.transport ?? nodeTransport;
  const userAgent = options.userAgent ?? SAFE_FETCH_USER_AGENT;
  /** The one exchange both reads share: every hop resolved, pinned and re-checked. */
  const exchange = async (
    url: string,
    { maxBytes, timeoutMs }: SafeFetchOptions,
  ): Promise<{ finalUrl: string; response: RawResponse }> => {
    const deadline = Date.now() + timeoutMs;
    let current = parseAllowedUrl(url);
    if (!current) throw new UnsafeUrlError();
    for (let hop = 0; hop <= SAFE_FETCH_REDIRECTS_MAX; hop += 1) {
      if (Date.now() >= deadline) throw new FetchFailedError("timeout");
      const address = await resolvePublic(current, lookup);
      const response = await transport(current, address, { maxBytes, deadline, userAgent });
      const location = response.headers.location;
      if (REDIRECT_STATUSES.has(response.status) && location !== undefined) {
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new FetchFailedError("protocol");
        }
        const allowed = parseAllowedUrl(next.href);
        if (!allowed) throw new UnsafeUrlError();
        current = allowed;
        continue;
      }
      return { finalUrl: current.href, response };
    }
    throw new FetchFailedError("redirects");
  };
  return {
    async fetchText(url: string, fetchOptions: SafeFetchOptions): Promise<SafeFetchResult> {
      const { finalUrl, response } = await exchange(url, fetchOptions);
      const contentType = response.headers["content-type"];
      return {
        status: response.status,
        finalUrl,
        text: decodeBody(response.body, contentType),
        contentType: mediaType(contentType),
      };
    },
    async fetchBytes(url: string, fetchOptions: SafeFetchOptions): Promise<SafeFetchBytesResult> {
      const { finalUrl, response } = await exchange(url, fetchOptions);
      return {
        status: response.status,
        finalUrl,
        bytes: response.body,
        contentType: mediaType(response.headers["content-type"]),
      };
    },
  };
}
