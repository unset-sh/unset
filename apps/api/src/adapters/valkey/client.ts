// One Valkey connection through Bun's built-in client (Bun 1.4.5 `RedisClient`, bun-types redis.d.ts; Valkey speaks
// the same protocol), shared by this folder's stores.
import { RedisClient } from "bun";

export type ValkeyOptions = {
  readonly url: string;
  readonly password?: string;
  /** The CA that signed Valkey's certificate, for `rediss:`. */
  readonly ca?: string;
  readonly timeoutMs: number;
};

export function clientOf(options: ValkeyOptions): RedisClient {
  const url = new URL(options.url);
  if (options.password !== undefined) url.password = encodeURIComponent(options.password);
  return new RedisClient(url.href, {
    // Commands wait for the connection (Bun's offline queue) up to the connection timeout; an upload is slow anyway,
    // and a store that stays down fails the upload as `unavailable`.
    connectionTimeout: options.timeoutMs,
    ...(url.protocol === "rediss:" ? { tls: options.ca === undefined ? true : { ca: options.ca } } : {}),
  });
}
