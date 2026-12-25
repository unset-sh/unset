// The two Valkeys: the cache, which may evict, and the queue, which never does and logs in as the API's own ACL
// user, each with one client that every store shares. Without a queue URL the queue is the cache; without a cache URL
// there is neither.
import type { BackendConfig } from "../../config.ts";
import { answerWithin, clientOf, type ValkeyClient, type ValkeyOptions } from "./client.ts";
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
  const queueState = queue === undefined ? undefined : stateOf(queue);
  return {
    cache,
    queue,
    /** For the background jobs, whose BullMQ brings its own client, and the plugin events. */
    queueOptions,
    /**
     * False only while the queue answers but is too old to count: that is a deploy in the wrong order. An outage leaves
     * it true, because pages need no queue and what does need it refuses by itself. The cache stays out.
     */
    ready: async () => (await queueState?.()) !== "too_old",
    /** Whether the queue does not answer; undefined when none is configured. */
    queueAway: async () => (queueState === undefined ? undefined : (await queueState()) === "away"),
  };
}

type QueueState = "up" | "away" | "too_old";

/** A queue slower than this reads as away, so a silent one never makes a health answer late. */
const STATE_WITHIN_MS = 500;

/**
 * PING each time; whether the server can count only once per connection, as only another server answers differently. One
 * found too old stays so, whatever fails after, until a server that can count answers. Those who ask meanwhile share
 * the question under way, which the client ends; no answer is kept.
 */
function stateOf(queue: ValkeyClient): () => Promise<QueueState> {
  let countsOn: number | undefined;
  let tooOld = false;
  let asking: Promise<QueueState> | undefined;
  const ask = async (): Promise<QueueState> => {
    await queue.ping();
    const connection = queue.connections();
    if (countsOn === connection) return "up";
    tooOld = !(await canCount(queue));
    if (tooOld) return "too_old";
    countsOn = connection;
    return "up";
  };
  const shared = () => (asking ??= ask().finally(() => (asking = undefined)));
  return async () => {
    const state = await answerWithin<QueueState>(shared, STATE_WITHIN_MS, "away");
    return state === "away" && tooOld ? "too_old" : state;
  };
}
