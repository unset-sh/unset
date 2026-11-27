// The shared rate-limit buckets (http/limits/shared-limit.ts) in Valkey, over Bun's built-in Redis client (Bun 1.4.5
// docs/runtime/redis.mdx; bun-types redis.d.ts). Only server.ts imports this file: `bun` exists under `bun server.ts`
// but not in Vite's build or dev server, so SvelteKit's side reaches the store through the process note (note.ts).
// One Lua script takes from every bucket at once or from none, on Valkey's own clock (TIME), so copies of web whose
// clocks differ still agree. A bucket is a hash {t: tokens, l: last refill in ms} that expires once it would be full
// again and has stood idle 60 s, like the process limiter's sweep. All of a request's keys go to one node: run one
// Valkey, not a cluster, until the keys gain a hash tag.
import { RedisClient } from "bun";
import type { SharedBucket, SharedBuckets } from "../http/limits/shared-limit.ts";

const TAKE = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local tokens = {}
local wait = 0
for i, key in ipairs(KEYS) do
  local capacity = tonumber(ARGV[2 * i - 1])
  local rate = tonumber(ARGV[2 * i])
  local held = redis.call('HMGET', key, 't', 'l')
  local left = tonumber(held[1]) or capacity
  local last = tonumber(held[2]) or now
  left = math.min(capacity, left + math.max(0, now - last) / 1000 * rate)
  tokens[i] = left
  if left < 1 then wait = math.max(wait, math.ceil((1 - left) / rate)) end
end
if wait > 0 then return wait end
for i, key in ipairs(KEYS) do
  local capacity = tonumber(ARGV[2 * i - 1])
  local rate = tonumber(ARGV[2 * i])
  redis.call('HSET', key, 't', tostring(tokens[i] - 1), 'l', now)
  redis.call('PEXPIRE', key, math.ceil(capacity / rate * 1000) + 60000)
end
return 0
`;

export type ValkeyBucketsOptions = {
  /** `redis:` or `rediss:` with no credentials (config/web.ts refuses them in the URL). */
  url: string;
  password: string;
  /** The CA that signed Valkey's certificate, for `rediss:`; none trusts the public CAs. */
  ca?: string;
  /** How long a take may wait before the gate limits from process memory instead. */
  timeoutMs: number;
};

/** How often a client that gave up reconnecting is asked to try again. */
const RECONNECT_EVERY_MS = 5_000;

export function createValkeyBuckets(
  options: ValkeyBucketsOptions,
): SharedBuckets & { ready(): Promise<void>; close(): void } {
  const url = new URL(options.url);
  url.password = encodeURIComponent(options.password);
  const client = new RedisClient(url.href, {
    connectionTimeout: options.timeoutMs,
    // A command while disconnected fails at once instead of waiting in a queue: the gate falls back right away.
    enableOfflineQueue: false,
    ...(url.protocol === "rediss:" ? { tls: options.ca === undefined ? true : { ca: options.ca } } : {}),
  });
  let triedAt = Number.NEGATIVE_INFINITY;
  // Bun stops reconnecting after maxRetries and does not start again on its own (redis.d.ts `maxRetries`).
  const reconnect = () => {
    if (client.connected || performance.now() - triedAt < RECONNECT_EVERY_MS) return;
    triedAt = performance.now();
    client.connect().catch(() => undefined);
  };
  return {
    async take(buckets: readonly SharedBucket[]) {
      const args = buckets.flatMap((b) => [String(b.capacity), String(b.refillPerSec)]);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Throws at once while disconnected (no offline queue), and rejects later on a server error.
        const call = client.eval(TAKE, buckets.length, ...buckets.map((b) => b.key), ...args);
        // Past the deadline nobody awaits it; a later rejection must not reach server.ts's unhandledRejection, which
        // drains the process.
        call.catch(() => undefined);
        const late = new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(new Error("valkey: no answer in time")), options.timeoutMs);
        });
        const wait: unknown = await Promise.race([call, late]);
        if (typeof wait !== "number" || !Number.isInteger(wait) || wait < 0) throw new Error("valkey: odd answer");
        return wait === 0 ? { ok: true } : { ok: false, retryAfterS: Math.max(1, wait) };
      } catch (error) {
        reconnect();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    /** Resolves once connected, or after `timeoutMs` either way: a store that is down never holds up the start. */
    ready: () =>
      Promise.race([client.connect(), new Promise((done) => setTimeout(done, options.timeoutMs))]).then(
        () => undefined,
        () => undefined,
      ),
    close: () => client.close(),
  };
}
