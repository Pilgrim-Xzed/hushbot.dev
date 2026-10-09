import type { LiveRun } from "@hush/contracts";

/**
 * The running reply of every bot with a run in flight, in memory: the
 * executor writes it as blocks arrive, `chat.get` and new stream subscribers
 * read it. Process-local by design (runs execute in the one API process).
 * Readers get copies, so a reply in flight is never handed out half-written.
 */
export interface LiveRuns {
  get(botId: string): LiveRun | null;
  /** Keeps the given object: the executor mutates it in place as the reply grows. */
  set(botId: string, live: LiveRun): void;
  delete(botId: string): void;
  /** The running replies among `botIds`, in that order. */
  listFor(botIds: readonly string[]): { botId: string; live: LiveRun }[];
}

export function createLiveRuns(): LiveRuns {
  const runs = new Map<string, LiveRun>();
  return {
    get(botId) {
      const live = runs.get(botId);
      return live ? structuredClone(live) : null;
    },
    set(botId, live) {
      runs.set(botId, live);
    },
    delete(botId) {
      runs.delete(botId);
    },
    listFor(botIds) {
      const out: { botId: string; live: LiveRun }[] = [];
      for (const botId of botIds) {
        const live = runs.get(botId);
        if (live) out.push({ botId, live: structuredClone(live) });
      }
      return out;
    },
  };
}
