import type { PageSummary } from "@hush/contracts";

const PREVIEW_LENGTH = 520;
const CACHE_LIMIT = 48;
const PARALLEL_READS = 3;

/** A compact text sample, never HTML or a remote image source. */
export function spacePreviewText(body: string): string {
  return body
    .slice(0, 4_000)
    .replace(/!\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*]|\d+[.)])\s+/gm, "")
    .replace(/^\s*```[^\n]*$/gm, "")
    .replace(/^\s*[-*_]{3,}\s*$/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, PREVIEW_LENGTH);
}

/**
 * One library's small in-memory cache. Revisions invalidate samples, failures
 * remain retryable, and a visible gallery never starts an unbounded read burst.
 */
export function createSpacePreviewReader(
  read: (page: PageSummary, signal: AbortSignal) => Promise<string>,
): ((page: PageSummary, signal?: AbortSignal) => Promise<string>) & { dispose: () => void } {
  type Subscriber = {
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
  };
  type Job = {
    key: string;
    page: PageSummary;
    controller: AbortController;
    subscribers: Set<Subscriber>;
  };
  const cache = new Map<string, string>();
  const pending = new Map<string, Job>();
  const queue: Job[] = [];
  let active = 0;
  let disposed = false;
  const cancelled = () => new DOMException("Preview cancelled", "AbortError");

  function pump() {
    while (!disposed && active < PARALLEL_READS && queue.length > 0) {
      const job = queue.shift()!;
      active += 1;
      void (async () => {
        try {
          const body = await read(job.page, job.controller.signal);
          if (disposed || job.controller.signal.aborted) return;
          const preview = spacePreviewText(body);
          cache.set(job.key, preview);
          if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
          for (const subscriber of job.subscribers) subscriber.resolve(preview);
        } catch (error) {
          for (const subscriber of job.subscribers) subscriber.reject(error);
        } finally {
          for (const subscriber of job.subscribers) subscriber.cleanup();
          job.subscribers.clear();
          if (pending.get(job.key) === job) pending.delete(job.key);
          active -= 1;
          pump();
        }
      })();
    }
  }

  function request(page: PageSummary, signal?: AbortSignal): Promise<string> {
    if (disposed || signal?.aborted) return Promise.reject(cancelled());
    const key = `${page.spaceId}/${page.id}/${page.revision}`;
    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
      return Promise.resolve(cached);
    }
    let job = pending.get(key);
    if (!job) {
      job = { key, page, controller: new AbortController(), subscribers: new Set() };
      pending.set(key, job);
      queue.push(job);
    }
    const current = job;
    const work = new Promise<string>((resolve, reject) => {
      const subscriber: Subscriber = {
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener("abort", abort),
      };
      const abort = () => {
        current.subscribers.delete(subscriber);
        subscriber.cleanup();
        reject(cancelled());
        if (current.subscribers.size > 0) return;
        current.controller.abort();
        if (pending.get(key) === current) pending.delete(key);
        const index = queue.indexOf(current);
        if (index !== -1) queue.splice(index, 1);
      };
      current.subscribers.add(subscriber);
      signal?.addEventListener("abort", abort, { once: true });
    });
    pump();
    return work;
  }

  function dispose() {
    disposed = true;
    queue.length = 0;
    cache.clear();
    for (const job of pending.values()) {
      job.controller.abort();
      for (const subscriber of job.subscribers) {
        subscriber.cleanup();
        subscriber.reject(cancelled());
      }
      job.subscribers.clear();
    }
    pending.clear();
  }

  return Object.assign(request, { dispose });
}
