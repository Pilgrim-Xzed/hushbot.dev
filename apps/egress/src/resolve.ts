import { Resolver } from "node:dns/promises";

/** The IPv4 addresses a name resolves to; aborting the signal cancels the query. */
export type Lookup = (hostname: string, signal: AbortSignal) => Promise<readonly string[]>;

export interface LookupOptions {
  /** Name servers ("address" or "address:port"); the system's when absent. */
  servers?: readonly string[];
  /** Per try, as c-ares counts it (it backs off on a retry); the defaults give up in about 7 s. */
  timeoutMs?: number;
  tries?: number;
}

/**
 * A records through c-ares. Not dns.lookup: getaddrinfo runs on libuv's small
 * thread pool and an abandoned lookup keeps its thread until the system
 * resolver gives up, so one zone that answers slowly would stall every
 * tenant's names. IPv4 only, because the VM has no IPv6 route. One Resolver
 * per lookup, since cancel() cancels everything on a resolver and must never
 * reach another tenant's query.
 */
export function createLookup(options: LookupOptions = {}): Lookup {
  const timeout = options.timeoutMs ?? 2_000;
  const tries = options.tries ?? 2;
  return async (hostname, signal) => {
    signal.throwIfAborted();
    const resolver = new Resolver({ timeout, tries });
    if (options.servers) resolver.setServers(options.servers);
    const cancel = (): void => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await resolver.resolve4(hostname);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
}
