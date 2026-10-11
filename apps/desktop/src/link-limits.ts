/**
 * What one link may cost the owner's Mac and its network. The relay keeps its
 * own caps; these hold on the Mac whatever the relay does.
 */

/** Streams one link may hold, dialing or open; more are refused (0x01). */
export const MAX_STREAMS_PER_LINK = 64;
/** New streams per second one link may sustain... */
export const NEW_STREAMS_PER_SECOND = 20;
/** ...and burst to: a runaway page must not look like a scanner from the owner's address. */
export const NEW_STREAM_BURST = 60;
/**
 * 8 Mbit/s per link each way the owner's uplink carries, a second's worth at
 * once: every byte a bot downloads goes back up it to the relay, and every
 * byte a bot uploads goes up it to the site. One bucket per direction.
 */
export const UPLOAD_BYTES_PER_SECOND = 1_000_000;
export const UPLOAD_BURST_BYTES = 1_000_000;
/**
 * Name lookups one link may have running. getaddrinfo runs at most two at a
 * time in the process's thread pool, so more would add no speed and only let
 * one bot's slow names queue ahead of every other bot's.
 */
export const MAX_LOOKUPS_PER_LINK = 4;

export interface TokenBucket {
  /** Takes `n` tokens when there are that many; false (and nothing taken) otherwise. */
  take(n: number): boolean;
  /** How long until `n` tokens are there. */
  waitMs(n: number): number;
}

/** `rate` tokens a second up to `burst`, starting full; `now` is monotonic milliseconds. */
export function createTokenBucket(rate: number, burst: number, now: () => number): TokenBucket {
  let tokens = burst;
  let at = now();
  const refill = (): void => {
    const time = now();
    tokens = Math.min(burst, tokens + ((time - at) / 1000) * rate);
    at = time;
  };
  return {
    take(n) {
      refill();
      if (tokens < n) return false;
      tokens -= n;
      return true;
    },
    waitMs(n) {
      refill();
      return tokens >= n ? 0 : Math.ceil(((n - tokens) / rate) * 1000);
    },
  };
}
