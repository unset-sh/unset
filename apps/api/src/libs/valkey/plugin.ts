// The two Valkeys, shared as `valkey`: the cache, which may evict, and the queue, which never does and logs in as the
// API's own ACL user. Without a queue URL the queue is the cache; without a cache URL there is neither.
import { Elysia } from "elysia";
import type { BackendConfig } from "../../config.ts";
import { answers, clientOf, type ValkeyOptions } from "./client.ts";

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
  const cache: ValkeyOptions | undefined =
    config.VALKEY_URL === undefined
      ? undefined
      : {
          url: config.VALKEY_URL,
          timeoutMs: config.VALKEY_TIMEOUT_MS,
          ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
          ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
        };
  const queue: ValkeyOptions | undefined =
    cache === undefined || config.VALKEY_QUEUE_URL === undefined
      ? cache
      : {
          url: config.VALKEY_QUEUE_URL,
          timeoutMs: cache.timeoutMs,
          username: config.VALKEY_QUEUE_USER,
          ...(config.VALKEY_QUEUE_PASSWORD ? { password: config.VALKEY_QUEUE_PASSWORD.reveal() } : {}),
          ...(cache.ca === undefined ? {} : { ca: cache.ca }),
        };
  let queueClient: ReturnType<typeof clientOf> | undefined;
  /** Whether the queue answers, or true when none is configured. The cache stays out: the API serves without it. */
  const ready = async () => {
    if (queue === undefined) return true;
    queueClient ??= clientOf(queue);
    return answers(queueClient, queue.timeoutMs);
  };
  return { cache, queue, ready };
}

export type Valkeys = ReturnType<typeof createValkeys>;

/** Routes get the readiness probe only: the options hold the Valkey passwords. */
export const valkey = (valkeys: Valkeys) =>
  new Elysia({ name: "libs.valkey" }).decorate("valkey", { ready: valkeys.ready });
