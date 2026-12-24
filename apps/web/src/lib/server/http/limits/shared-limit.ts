// Rate limits that hold across every copy of web. Per-address, per-client and per-member buckets live in a shared
// store (Valkey, src/lib/server/valkey/); site-wide ceilings stay per process. When the store cannot answer, the
// process limits from its own memory, so a request is always limited.
import { createHmac } from "node:crypto";
import { definePolicies, type PolicyName, type PolicyTable } from "./policy.ts";
import { bucketKey, pseudonymOf, type RateLimiter, type RateSubject, type RateVerdict } from "./rate-limit.ts";

/** One shared bucket: `capacity` at once, refilled at `refillPerSec`, under a key that names no one. */
export type SharedBucket = Readonly<{ key: string; capacity: number; refillPerSec: number }>;

/** The store every copy of web shares. `take` takes `cost` tokens, or answers how long until there are as many; it rejects when it cannot answer. */
export type SharedBuckets = { take(bucket: SharedBucket, cost: number): Promise<RateVerdict> };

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
 * A request counts against one shared bucket: its address or sign-in key, or its member. The store takes from one at a
 * time, so a policy that names two for the same request is a mistake and stops the start.
 */
function requireOneShared(table: PolicyTable): void {
  for (const [name, policy] of Object.entries(table)) {
    const members = policy.filter((entry) => entry.scope === "did").length;
    const visitors = policy.filter((entry) => entry.scope === "ip" || entry.scope === "client").length;
    if (members > 1 || visitors > 1)
      throw new Error(`rate-limit policy ${name} has two shared buckets for one request`);
  }
}

/** The limiter the gate uses: the process's own without a store; with one, every copy derives the same daily salt from the shared key. */
export function createLimiter(table: PolicyTable, options: LimiterOptions) {
  const policies = definePolicies(table);
  requireOneShared(policies);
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

  /** The shared bucket this request counts against, or none when the policy has no entry for its subject. */
  function sharedBucket(policy: PolicyName, subject: RateSubject, key: Uint8Array): SharedBucket | undefined {
    const daySalt = saltFor(key);
    for (const [i, entry] of (policies[policy] ?? []).entries()) {
      if (entry.scope === "global") continue;
      const found = bucketKey(`rl:${policy}#${i}:`, entry, subject, (text) => pseudonymOf(daySalt, text));
      if (found) return { key: found.key, capacity: found.capacity, refillPerSec: entry.refillPerSec };
    }
    return undefined;
  }

  const ceilings = (policy: PolicyName, subject: RateSubject, cost: number): RateVerdict =>
    Object.hasOwn(withCeilings, policy) ? options.ceilings.consume(policy, subject, cost) : { ok: true };

  return {
    /** One request by `subject` under `policy`, worth `cost` tokens. An unknown policy name is a bug and throws. */
    async consume(policy: PolicyName, subject: RateSubject, cost = 1): Promise<RateVerdict> {
      if (!Object.hasOwn(policies, policy)) throw new Error(`unknown rate-limit policy: ${policy}`);
      const { shared } = options;
      if (shared === undefined) return options.local.consume(policy, subject, cost);
      const bucket = sharedBucket(policy, subject, shared.key);
      let verdict: RateVerdict;
      try {
        verdict = bucket === undefined ? { ok: true } : await shared.buckets.take(bucket, cost);
      } catch {
        options.onSharedDown();
        return options.local.consume(policy, subject, cost);
      }
      return verdict.ok ? ceilings(policy, subject, cost) : verdict;
    },
    /** Sweeps the process's own buckets; the store expires its own. */
    sweep(): void {
      options.local.sweep();
      options.ceilings.sweep();
    },
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
