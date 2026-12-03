// Per-browser request limits on the door's public routes that cost the API, the homeserver or a signature check: fixed
// windows (a minute unless named) counted in memory, keyed by a sha256 the routes already hold (never a cookie or address). Web's
// limiter (apps/web http/limits) lives in that app and its shared buckets in Valkey, which the door has not got.
// shortcut: per process, so N door replicas allow N times the limit; move to a shared store before running two.

const WINDOW_MS = 60_000;
/** Past this many keys in one window, new keys share one bucket, so forged cookies cannot grow the map without end. */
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
    const bucket = spent.has(key) || spent.size < MAX_KEYS ? key : "overflow";
    const count = (spent.get(bucket) ?? 0) + 1;
    spent.set(bucket, count);
    return count <= perWindow;
  };
}
