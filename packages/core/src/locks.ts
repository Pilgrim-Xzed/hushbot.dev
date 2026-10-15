export type LockMode = "exclusive" | "shared";

export interface LockOptions {
  /** Default "exclusive". */
  mode?: LockMode;
}

/**
 * Critical sections by key: in this process (memory) or across the API and
 * every worker (Postgres). `exclusive` runs `work` alone for its key, in
 * arrival order; that is what makes send/claim/stop check-then-act sequences
 * atomic, and bot creation holds a `user:<id>` key the same way so a plan's
 * bot limit is counted and enforced in one step. `shared` runs alongside the
 * other shared holders of the key; an exclusive request waits for every
 * holder granted before it and bars every request made after it until it
 * has finished, so an exclusive section drains and barriers the shared ones.
 *
 * A request for a key made inside that key's own section queues behind it,
 * so a section may start such work and let it run after it ends, but must
 * never await it. Lock order across keys: `user:<userId>`, then a bot id,
 * then `computer-owner:<userId>`, then nothing. Never hold a key through a
 * boot, a provider wait or an owner wait.
 */
export interface BotLocks {
  withLock<T>(key: string, work: () => Promise<T>, options?: LockOptions): Promise<T>;
}

interface Waiter {
  mode: LockMode;
  grant: () => void;
}

interface KeyState {
  readers: number;
  writer: boolean;
  queue: Waiter[];
}

export function createBotLocks(): BotLocks {
  const keys = new Map<string, KeyState>();
  const stateFor = (key: string): KeyState => {
    let state = keys.get(key);
    if (!state) {
      state = { readers: 0, writer: false, queue: [] };
      keys.set(key, state);
    }
    return state;
  };
  const admits = (state: KeyState, mode: LockMode): boolean =>
    mode === "shared" ? !state.writer : !state.writer && state.readers === 0;
  const take = (state: KeyState, mode: LockMode): void => {
    if (mode === "shared") state.readers += 1;
    else state.writer = true;
  };
  // Strict FIFO: the head is granted while it fits; a queued exclusive stops
  // every later shared request until it has run.
  const dispatch = (key: string, state: KeyState): void => {
    let head = state.queue[0];
    while (head && admits(state, head.mode)) {
      state.queue.shift();
      take(state, head.mode);
      head.grant();
      head = state.queue[0];
    }
    if (!state.writer && state.readers === 0 && state.queue.length === 0) keys.delete(key);
  };
  return {
    async withLock(key, work, options) {
      const mode = options?.mode ?? "exclusive";
      const state = stateFor(key);
      if (state.queue.length === 0 && admits(state, mode)) take(state, mode);
      else await new Promise<void>((grant) => state.queue.push({ mode, grant }));
      try {
        return await work();
      } finally {
        if (mode === "shared") state.readers -= 1;
        else state.writer = false;
        dispatch(key, state);
      }
    },
  };
}
