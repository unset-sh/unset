// The rate-limit primitive: token buckets held only in process memory, under keys that are a
// salted HMAC of the client's IP rate key, server-checked client key or DID, so the map is never a record of who
// visited. The salt is 32 random bytes, replaced every 24 h; it is never written, logged or exported.
import { createHmac, randomBytes } from "node:crypto";
import type { ClientIp } from "../client-ip.ts";
import { definePolicies, type PolicyEntry, type PolicyName, type PolicyTable } from "./policy.ts";

/** `client` is the server-checked sign-in key, or null when that request has none. A DID pass carries no client. */
export type RateSubject = { ip: ClientIp | null; client?: string | null } | { did: string };
export type RateVerdict = { ok: true } | { ok: false; retryAfterS: number };

export type RateLimiterOptions = {
  /** RATE_LIMIT_MAX_KEYS: past it, a new key shares its policy's strict overflow bucket instead of being added. */
  maxKeys: number;
  /** Called when `consume` fails and denies (it logs `ratelimit.error`). */
  onError: () => void;
  /** Milliseconds; injectable for tests. */
  now?: () => number;
};

type Bucket = { tokens: number; lastRefill: number; lastSeen: number; capacity: number; refillPerSec: number };

const SALT_TTL_MS = 24 * 60 * 60 * 1000;
/** A bucket is swept once it has refilled and stood idle this long (the plan's 60 s TTL). */
const IDLE_MS = 60_000;
/** The unknown address and the overflow bucket get a tenth of the policy's capacity, at least 1. */
const strict = (capacity: number) => Math.max(1, Math.floor(capacity / 10));

/** A salted HMAC of `text`, so a bucket key never names an address, a client key or a DID. */
export const pseudonymOf = (salt: Uint8Array, text: string): string =>
  createHmac("sha256", salt).update(text).digest("base64url").slice(0, 22);

/** The bucket for a server-checked client key. A missing key shares one bucket, so a forged cookie never gets a fresh one. */
function clientBucket(
  prefix: string,
  entry: PolicyEntry,
  subject: RateSubject,
  pseudonym: (text: string) => string,
): { key: string; capacity: number } | null {
  if (!("ip" in subject)) return null;
  const client = subject.client;
  if (client === undefined || client === null || client === "")
    return { key: `${prefix}client:unknown`, capacity: entry.capacity };
  return { key: `${prefix}client:${pseudonym(client)}`, capacity: entry.capacity };
}

function ipBucket(
  prefix: string,
  entry: PolicyEntry,
  subject: RateSubject,
  pseudonym: (text: string) => string,
): { key: string; capacity: number } | null {
  if (!("ip" in subject)) return null;
  if (subject.ip === null) return { key: `${prefix}ip:unknown`, capacity: strict(entry.capacity) };
  return { key: `${prefix}ip:${pseudonym(subject.ip.rateKey())}`, capacity: entry.capacity };
}

/** Step 1: the bucket key and capacity for one entry, or none when its scope is not this subject's; shared with shared-limit.ts. */
export function bucketKey(
  prefix: string,
  entry: PolicyEntry,
  subject: RateSubject,
  pseudonym: (text: string) => string,
): { key: string; capacity: number } | null {
  switch (entry.scope) {
    case "global":
      return "ip" in subject ? { key: `${prefix}g`, capacity: entry.capacity } : null;
    case "did":
      return "did" in subject ? { key: `${prefix}did:${pseudonym(subject.did)}`, capacity: entry.capacity } : null;
    case "client":
      return clientBucket(prefix, entry, subject, pseudonym);
    case "ip":
      return ipBucket(prefix, entry, subject, pseudonym);
    default: {
      const unreachable: never = entry.scope;
      throw new Error(`unknown rate-limit scope: ${String(unreachable)}`);
    }
  }
}

export function createRateLimiter(table: PolicyTable, options: RateLimiterOptions) {
  const policies = definePolicies(table);
  const now = options.now ?? (() => performance.now());
  const buckets = new Map<string, Bucket>();
  const overflow = new Map<string, Bucket>();
  let salt = randomBytes(32);
  let saltAt = now();

  const keyFor = (prefix: string, entry: PolicyEntry, subject: RateSubject) =>
    bucketKey(prefix, entry, subject, (text) => pseudonymOf(salt, text));

  /** Step 2: the bucket, refilled to `at`. A new key past the cap shares the entry's strict overflow bucket. */
  function bucketFor(key: string, prefix: string, capacity: number, entry: PolicyEntry, at: number): Bucket {
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      const full = (cap: number) => ({
        tokens: cap,
        lastRefill: at,
        lastSeen: at,
        capacity: cap,
        refillPerSec: entry.refillPerSec,
      });
      if (buckets.size < options.maxKeys) {
        bucket = full(capacity);
        buckets.set(key, bucket);
      } else {
        bucket = overflow.get(prefix) ?? full(strict(entry.capacity));
        overflow.set(prefix, bucket);
      }
    }
    const elapsedS = Math.max(0, at - bucket.lastRefill) / 1000; // a clock that jumps back refills nothing
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsedS * bucket.refillPerSec);
    bucket.lastRefill = at;
    return bucket;
  }

  /** Steps 1–4: deny if any of the subject's buckets holds less than `cost`, consuming from none; else take it from each. */
  function take(policy: PolicyName, subject: RateSubject, cost: number): RateVerdict {
    const at = now();
    const entries = policies[policy] ?? [];
    const held = entries.flatMap((entry, i) => {
      const prefix = `${policy}#${i}:`;
      const found = keyFor(prefix, entry, subject);
      return found ? [bucketFor(found.key, prefix, found.capacity, entry, at)] : [];
    });
    // The longest wait, since a retry after a shorter one would find another bucket still empty.
    const waits = held
      .filter((bucket) => bucket.tokens < cost)
      .map((bucket) => Math.ceil((cost - bucket.tokens) / bucket.refillPerSec));
    if (waits.length > 0) return { ok: false, retryAfterS: Math.max(1, ...waits) };
    for (const bucket of held) {
      bucket.tokens -= cost;
      bucket.lastSeen = at;
    }
    return { ok: true };
  }

  return {
    /** One request by `subject` under `policy`, worth `cost` tokens. An unknown policy name is a bug and throws; any other error denies. */
    consume(policy: PolicyName, subject: RateSubject, cost = 1): RateVerdict {
      if (!Object.hasOwn(policies, policy)) throw new Error(`unknown rate-limit policy: ${policy}`);
      try {
        return take(policy, subject, cost);
      } catch {
        options.onError();
        return { ok: false, retryAfterS: 1 }; // fail closed (OWASP A10)
      }
    },
    /** Steps 5–6, every 10 s: drop a bucket once it is full and idle 60 s; every 24 h replace the salt and clear the map. */
    sweep(): void {
      const at = now();
      if (at - saltAt >= SALT_TTL_MS) {
        salt = randomBytes(32);
        saltAt = at;
        buckets.clear();
        overflow.clear();
        return;
      }
      for (const [key, b] of buckets) {
        const refilled = Math.max(0, at - b.lastRefill) / 1000 >= (b.capacity - b.tokens) / b.refillPerSec;
        if (refilled && at - b.lastSeen > IDLE_MS) buckets.delete(key);
      }
    },
    /** The current bucket keys (tests and diagnostics): pseudonyms only, never an address or a DID. */
    keys: (): string[] => [...buckets.keys()],
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
