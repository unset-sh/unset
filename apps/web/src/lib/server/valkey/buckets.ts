// The shared rate-limit buckets (http/limits/shared-limit.ts) in Valkey over Bun's Redis client. compose.ts imports
// this only outside `vite dev`, since `bun` does not exist in Vite. One Lua script refills a bucket and takes from it on
// Valkey's own clock; a bucket is a hash {t: tokens, l: last refill in ms} that expires once full and idle 60 s. No
// native command does this: INCREX counts in fixed windows, which let twice the limit through around each edge.
import { untilAbort } from "@unset-sh/server-kit";
import { RedisClient } from "bun";
import type { SharedBucket, SharedBuckets } from "../http/limits/shared-limit.ts";

const TAKE = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local held = redis.call('HMGET', KEYS[1], 't', 'l')
local left = tonumber(held[1]) or capacity
local last = tonumber(held[2]) or now
left = math.min(capacity, left + math.max(0, now - last) / 1000 * rate)
if left < cost then return math.max(1, math.ceil((cost - left) / rate)) end
redis.call('HSET', KEYS[1], 't', tostring(left - cost), 'l', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate * 1000) + 60000)
return 0
`;

export type ValkeyBucketsOptions = {
  /** `redis:` or `rediss:` with no credentials (config/web.ts refuses them in the URL). */
  url: string;
  /** The ACL user; `default` is the one `requirepass` sets. */
  username?: string;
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
  if (options.username !== undefined) url.username = encodeURIComponent(options.username);
  url.password = encodeURIComponent(options.password);
  const client = new RedisClient(url.href, {
    connectionTimeout: options.timeoutMs,
    // A command while disconnected fails at once instead of waiting in a queue: the gate falls back right away.
    enableOfflineQueue: false,
    ...(url.protocol === "rediss:" ? { tls: options.ca === undefined ? true : { ca: options.ca } } : {}),
  });
  let triedAt = Number.NEGATIVE_INFINITY;
  // Bun stops reconnecting after maxRetries and does not start again on its own.
  const reconnect = () => {
    if (client.connected || performance.now() - triedAt < RECONNECT_EVERY_MS) return;
    triedAt = performance.now();
    client.connect().catch(() => undefined);
  };
  return {
    async take({ key, capacity, refillPerSec }: SharedBucket, cost: number) {
      const deadline = AbortSignal.timeout(options.timeoutMs);
      try {
        // Throws at once while disconnected (no offline queue), and rejects later on a server error.
        const call = client.eval(TAKE, 1, key, String(capacity), String(refillPerSec), String(cost));
        const wait: unknown = await untilAbort(call, deadline);
        if (typeof wait !== "number" || !Number.isInteger(wait) || wait < 0) throw new Error("valkey: odd answer");
        return wait === 0 ? { ok: true } : { ok: false, retryAfterS: wait };
      } catch (error) {
        // A connection that stopped answering can stay open for many minutes, each request waiting on it: a new one.
        if (deadline.aborted) client.close();
        reconnect();
        throw error;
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
