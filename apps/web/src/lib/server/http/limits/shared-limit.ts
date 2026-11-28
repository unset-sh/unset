// Rate limits that hold across every copy of web (Alex, 2026-11-26: "make sure that we can scale easily as it grows").
// Per-address, per-client and per-member buckets live in a store every copy shares (Valkey, src/lib/server/valkey/);
// the site-wide ceilings stay in each process, because each protects its own process. When the store cannot answer, the
// process limits from its own memory and says so (Alex's choice, 2026-11-26: "Fall back to per-process limits"), so a
// request is always limited and an outage of the store never takes the site down.
import { createHmac } from "node:crypto";
import { definePolicies, type PolicyName, type PolicyTable } from "./policy.ts";
import { bucketKey, pseudonymOf, type RateLimiter, type RateSubject, type RateVerdict } from "./rate-limit.ts";

/** One shared bucket: `capacity` at once, refilled at `refillPerSec`, under a key that names no one. */
export type SharedBucket = Readonly<{ key: string; capacity: number; refillPerSec: number }>;

/**
 * The store every copy of web shares. `take` is all or nothing: it takes one token from each bucket, or none when any
 * is empty and says how long until that one has a token. It rejects when it cannot answer.
 */
export type SharedBuckets = { take(buckets: readonly SharedBucket[]): Promise<RateVerdict> };

export type LimiterOptions = {
  /** The whole table in process memory: the limit while the store is down, and every limit when there is none. */
  local: RateLimiter;
  /** The site-wide (`global`) entries only, in process memory, for while the store answers. */
  ceilings: RateLimiter;
  shared?: { buckets: SharedBuckets; key: Uint8Array };
  /** Called each time the store fails and the process limits from its own memory instead. */
  onSharedDown: () => void;
  /** Milliseconds since the epoch; injectable for tests. */
  now?: () => number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** The table cut down to its `global` entries; a policy with none is left out. */
export function ceilingsOf(table: PolicyTable): PolicyTable {
  const kept = Object.entries(table).flatMap(([name, policy]) => {
    const ceilings = policy.filter((entry) => entry.scope === "global");
    return ceilings.length > 0 ? [[name, ceilings] as const] : [];
  });
  return definePolicies(Object.fromEntries(kept));
}

/**
 * The limiter the gate uses. Without a store it is the process's own. With one, every copy derives the same salt for
 * the day from the shared key, so the copies agree on a bucket's key; a new day starts every bucket afresh, as the
 * process limiter's own daily salt does.
 */
export function createLimiter(table: PolicyTable, options: LimiterOptions) {
  const policies = definePolicies(table);
  const withCeilings = ceilingsOf(policies);
  const now = options.now ?? Date.now;
  let day = Number.NaN;
  let salt: Uint8Array = new Uint8Array();

  const saltFor = (key: Uint8Array): Uint8Array => {
    const today = Math.floor(now() / DAY_MS);
    if (today !== day) {
      day = today;
      salt = createHmac("sha256", key).update(`unset.web.rate-limit:${today}`).digest();
    }
    return salt;
  };

  function sharedBuckets(policy: PolicyName, subject: RateSubject, key: Uint8Array): SharedBucket[] {
    const daySalt = saltFor(key);
    return (policies[policy] ?? []).flatMap((entry, i) => {
      if (entry.scope === "global") return [];
      const found = bucketKey(`rl:${policy}#${i}:`, entry, subject, (text) => pseudonymOf(daySalt, text));
      return found ? [{ key: found.key, capacity: found.capacity, refillPerSec: entry.refillPerSec }] : [];
    });
  }

  const ceilings = (policy: PolicyName, subject: RateSubject): RateVerdict =>
    Object.hasOwn(withCeilings, policy) ? options.ceilings.consume(policy, subject) : { ok: true };

  return {
    /** One request by `subject` under `policy`. An unknown policy name is a bug and throws. */
    async consume(policy: PolicyName, subject: RateSubject): Promise<RateVerdict> {
      if (!Object.hasOwn(policies, policy)) throw new Error(`unknown rate-limit policy: ${policy}`);
      const { shared } = options;
      if (shared === undefined) return options.local.consume(policy, subject);
      const buckets = sharedBuckets(policy, subject, shared.key);
      let verdict: RateVerdict;
      try {
        verdict = buckets.length === 0 ? { ok: true } : await shared.buckets.take(buckets);
      } catch {
        options.onSharedDown();
        return options.local.consume(policy, subject);
      }
      return verdict.ok ? ceilings(policy, subject) : verdict;
    },
    /** Sweeps the process's own buckets; the store expires its own. */
    sweep(): void {
      options.local.sweep();
      options.ceilings.sweep();
    },
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
