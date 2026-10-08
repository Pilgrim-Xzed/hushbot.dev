/**
 * Per-bot critical sections. Runs execute in the single API process, so an
 * in-process lock is the one source of truth that makes send/claim/stop
 * check-then-act sequences atomic. Bot creation holds a `user:<id>` key the
 * same way, so a plan's bot limit is counted and enforced in one step.
 */
export interface BotLocks {
  withLock<T>(botId: string, work: () => Promise<T>): Promise<T>;
}

export function createBotLocks(): BotLocks {
  const tails = new Map<string, Promise<unknown>>();
  return {
    async withLock(botId, work) {
      const previous = tails.get(botId) ?? Promise.resolve();
      const run = previous.then(work, work);
      const tail = run.catch(() => {});
      tails.set(botId, tail);
      try {
        return await run;
      } finally {
        if (tails.get(botId) === tail) tails.delete(botId);
      }
    },
  };
}
