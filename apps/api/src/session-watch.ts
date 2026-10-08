export interface SessionWatch {
  /** Aborts when the given signal does, or once the session is gone. */
  readonly signal: AbortSignal;
  /** True when the session ending (not the caller) aborted `signal`. */
  revoked(): boolean;
  /** Stops checking; call once the stream is over. */
  stop(): void;
}

/**
 * Re-checks a long-lived stream's session every `intervalMs`, so a logout or
 * expiry ends streams that were opened while it was valid. A failed check
 * (e.g. a database hiccup) is not a revocation; the next one decides.
 */
export function watchSession(
  signal: AbortSignal,
  stillValid: () => Promise<boolean>,
  intervalMs: number,
): SessionWatch {
  const revocation = new AbortController();
  let checking = false;
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    void stillValid()
      .then((valid) => {
        if (!valid) revocation.abort();
      })
      .catch(() => {})
      .finally(() => {
        checking = false;
      });
  }, intervalMs);
  return {
    signal: AbortSignal.any([signal, revocation.signal]),
    revoked: () => revocation.signal.aborted,
    stop: () => clearInterval(timer),
  };
}
