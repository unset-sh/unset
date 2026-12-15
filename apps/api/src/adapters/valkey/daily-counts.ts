// A limited new member's use of each daily allowance (domains/trust), counted per UTC day and forgotten two days later.
// A spend over the limit is taken back in the same script, so refusals never use up tomorrow's room or outlive the day.
import type { Did } from "../../domains/identity/index.ts";
import type { Counted, TrustPorts } from "../../domains/trust/trust.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

const SPEND = `
local used = redis.call("INCR", KEYS[1])
if used == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
if used > tonumber(ARGV[2]) then redis.call("DECR", KEYS[1]) return 0 end
return 1`;

const REFUND = `
local used = tonumber(redis.call("GET", KEYS[1]) or "0")
if used > 0 then redis.call("DECR", KEYS[1]) end
return 1`;

const KEEP_MS = 2 * 86_400_000;

const keyOf = (did: Did, action: Counted, now: Date) => `trust-day:${action}:${did}:${now.toISOString().slice(0, 10)}`;

export function createDailyCounts(options: ValkeyOptions, now: () => Date = () => new Date()): TrustPorts["counter"] {
  const client = clientOf(options);
  return {
    async spend(did, action, limit) {
      const key = keyOf(did, action, now());
      return Number(await client.send("EVAL", [SPEND, "1", key, String(KEEP_MS), String(limit)])) === 1;
    },
    async refund(did, action) {
      await client.send("EVAL", [REFUND, "1", keyOf(did, action, now())]);
    },
    async used(did, action) {
      return Number((await client.get(keyOf(did, action, now()))) ?? 0);
    },
  };
}

/** The same counts in this process alone, for a deployment without Valkey: one API process, counts lost on restart. */
export function createLocalDailyCounts(now: () => Date = () => new Date()): TrustPorts["counter"] {
  const counts = new Map<string, number>();
  const today = (did: Did, action: Counted) => {
    const key = keyOf(did, action, now());
    const day = key.slice(-10);
    for (const kept of counts.keys()) if (!kept.endsWith(day)) counts.delete(kept);
    return key;
  };
  return {
    spend(did, action, limit) {
      const key = today(did, action);
      const used = counts.get(key) ?? 0;
      if (used >= limit) return Promise.resolve(false);
      counts.set(key, used + 1);
      return Promise.resolve(true);
    },
    refund(did, action) {
      const key = today(did, action);
      counts.set(key, Math.max(0, (counts.get(key) ?? 0) - 1));
      return Promise.resolve();
    },
    used(did, action) {
      return Promise.resolve(counts.get(today(did, action)) ?? 0);
    },
  };
}
