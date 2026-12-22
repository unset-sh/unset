// The two Valkeys: the cache, which may evict, and the queue, which never does and logs in as the API's own ACL
// user, each with one client that every store shares. Without a queue URL the queue is the cache; without a cache URL
// there is neither.
import type { BackendConfig } from "../../config.ts";
import { answers, clientOf, type ValkeyClient, type ValkeyOptions } from "./client.ts";
import { canCount } from "./counter.ts";

type ValkeyConfig = Pick<
  BackendConfig,
  | "VALKEY_URL"
  | "VALKEY_TIMEOUT_MS"
  | "VALKEY_PASSWORD"
  | "VALKEY_TLS_CA"
  | "VALKEY_QUEUE_URL"
  | "VALKEY_QUEUE_USER"
  | "VALKEY_QUEUE_PASSWORD"
>;

export function createValkeys(config: ValkeyConfig) {
  const cacheOptions: ValkeyOptions | undefined =
    config.VALKEY_URL === undefined
      ? undefined
      : {
          url: config.VALKEY_URL,
          timeoutMs: config.VALKEY_TIMEOUT_MS,
          ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
          ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
        };
  const queueOptions: ValkeyOptions | undefined =
    cacheOptions === undefined || config.VALKEY_QUEUE_URL === undefined
      ? cacheOptions
      : {
          url: config.VALKEY_QUEUE_URL,
          timeoutMs: cacheOptions.timeoutMs,
          username: config.VALKEY_QUEUE_USER,
          ...(config.VALKEY_QUEUE_PASSWORD ? { password: config.VALKEY_QUEUE_PASSWORD.reveal() } : {}),
          ...(cacheOptions.ca === undefined ? {} : { ca: cacheOptions.ca }),
        };
  const cache = cacheOptions === undefined ? undefined : clientOf(cacheOptions);
  const queue = queueOptions === undefined || queueOptions === cacheOptions ? cache : clientOf(queueOptions);
  /**
   * Whether the queue answers and can count, or true when none is configured. The cache stays out: the API serves
   * without it.
   */
  const ready = queue === undefined ? () => Promise.resolve(true) : readinessOf(queue, config.VALKEY_TIMEOUT_MS);
  return {
    cache,
    queue,
    /** For the background jobs, whose BullMQ brings its own client, and the plugin events. */
    queueOptions,
    ready,
  };
}

/** PING each time; whether the server can count only once per connection, as only another server answers differently. */
function readinessOf(queue: ValkeyClient, timeoutMs: number): () => Promise<boolean> {
  let countsOn: number | undefined;
  const ask = async () => {
    await queue.ping();
    const connection = queue.connections();
    if (countsOn === connection) return true;
    if (!(await canCount(queue))) return false;
    countsOn = connection;
    return true;
  };
  return () => answers(ask, timeoutMs);
}

export type Valkeys = ReturnType<typeof createValkeys>;
