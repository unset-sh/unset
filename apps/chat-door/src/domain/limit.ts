// Per-browser request limits on the door's public routes that cost the API, the homeserver or a signature check: fixed
// windows (a minute unless named) counted in memory, keyed by a sha256 the routes already hold (never a cookie or address). Web's
// limiter (apps/web http/limits) lives in that app and its shared buckets in Valkey, which the door has not got.
// shortcut: per process, so N door replicas allow N times the limit. Alex (2026-12-03): fine while there is one; move to
// a shared store (Valkey, as web's) before running a second.

const WINDOW_MS = 60_000;
/**
 * Past this many keys in one window, a new key takes the place of the oldest one, so forged keys cannot grow the map
 * without end. They gain nothing by it: a forged key already starts with a fresh count. One shared overflow bucket
 * would instead let anyone who filled the map refuse every new browser for the rest of the window.
 */
const MAX_KEYS = 100_000;

/** True while `key` has calls left in the current window; each call spends one. */
export type Limit = (key: string) => boolean;

export function createLimit(perWindow: number, now: () => number, windowMs = WINDOW_MS): Limit {
  let windowStart = Number.NEGATIVE_INFINITY;
  let spent = new Map<string, number>();
  return (key) => {
    const at = now();
    if (at - windowStart >= windowMs) {
      windowStart = at;
      spent = new Map();
    }
    if (!spent.has(key) && spent.size >= MAX_KEYS) {
      const oldest = spent.keys().next().value;
      if (oldest !== undefined) spent.delete(oldest);
    }
    const count = (spent.get(key) ?? 0) + 1;
    spent.set(key, count);
    return count <= perWindow;
  };
}
