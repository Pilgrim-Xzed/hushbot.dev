import type { SystemStatus } from "@hush/contracts";
import { onCleanup } from "solid-js";
import type { EgressLink } from "../desktop";
import { rpc } from "../rpc";

/** A single signed-in surface's first-run connection decision, never cached across accounts. */
export function createEgressInitializer(options: {
  link: EgressLink | null;
  status?: () => SystemStatus | null;
  onStatus?: (status: SystemStatus) => void;
  onReady?: () => void;
  onError?: () => void;
}): () => Promise<void> {
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const signal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(20_000)]);
  let initialized = false;
  let pending: Promise<void> | undefined;
  return () => {
    const { link } = options;
    if (lifetime.signal.aborted) return Promise.reject(new Error("The account changed."));
    if (!link || initialized) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      const status = options.status?.() ?? (await rpc.system.status({ signal: signal() }));
      lifetime.signal.throwIfAborted();
      options.onStatus?.(status);
      if (status.computers.egress) {
        // The server keeps existing off, other-device, and legacy choices.
        await rpc.computer.initializeEgress({ deviceId: link.deviceId }, { signal: signal() });
        lifetime.signal.throwIfAborted();
        await link.sync();
      }
      lifetime.signal.throwIfAborted();
      initialized = true;
      options.onReady?.();
    })()
      .catch((error: unknown) => {
        if (!lifetime.signal.aborted) options.onError?.();
        throw error;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
