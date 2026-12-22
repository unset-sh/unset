// The memory behind the shared identity resolver: the stores its official caches (@atproto-labs/did-resolver,
// @atproto-labs/handle-resolver) keep answers in, and one lookup for many callers.
import { SimpleStoreMemory } from "@atproto-labs/simple-store-memory";

export type TieredCacheOptions<K, V> = {
  /** Entries in each half. */
  readonly max: number;
  /** How long an answer is fresh. */
  readonly ttlMs: number;
  /** How long it may still be asked for as `lastKnown`. */
  readonly keepMs: number;
  readonly now: () => number;
  /** Whether the entry is one of ours; a database that cannot tell means it is not. */
  readonly ours: (key: K, value: V) => Promise<boolean>;
};

/** Rough bytes in each half, as SimpleStoreMemory counts them: a DID document may be 64 KiB. */
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * A bounded store in two halves, each dropping its own least recently used: members of unset, and everyone else.
 * Anyone can make us look up any number of handles and did:web accounts, so what strangers fill never costs a member
 * their place.
 */
export function createTieredCache<K extends string, V extends object | string>(options: TieredCacheOptions<K, V>) {
  type Held = { readonly value: V; readonly at: number };
  const half = () => new SimpleStoreMemory<K, Held>({ max: options.max, maxSize: MAX_BYTES });
  const [members, strangers] = [half(), half()];
  const within = (key: K, ageMs: number): V | undefined => {
    const held = members.get(key) ?? strangers.get(key);
    return held !== undefined && options.now() - held.at < ageMs ? held.value : undefined;
  };
  const del = (key: K): void => {
    members.del(key);
    strangers.del(key);
  };
  return {
    get: (key: K): V | undefined => within(key, options.ttlMs),
    /** The last answer, though no longer fresh: for naming an account during an outage, never for a decision. */
    lastKnown: (key: K): V | undefined => within(key, options.keepMs),
    async set(key: K, value: V): Promise<void> {
      const held = { value, at: options.now() };
      const ours = await options.ours(key, value).catch(() => false);
      del(key);
      (ours ? members : strangers).set(key, held);
    },
    del,
  };
}

/**
 * Callers asking for one key at once share one lookup, its failure included: the library's own cache makes each waiter
 * of a failed lookup start another, one after the other, so in an outage the last of many would wait for all of them.
 */
export function createSharedLookups<T>() {
  const running = new Map<string, Promise<T>>();
  return (key: string, lookup: () => Promise<T>): Promise<T> => {
    const joined = running.get(key);
    if (joined !== undefined) return joined;
    const started = lookup().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  };
}
