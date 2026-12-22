// A limited new member's use of each daily allowance (domains/trust), counted per UTC day and forgotten two days later.
// Each call names the moment the action was asked for, so one given back after midnight returns to the day it came from.
import type { Did } from "../../domains/identity/index.ts";
import type { Counted, TrustPorts } from "../../domains/trust/trust.ts";
import type { ValkeyClient } from "./client.ts";
import { countOne, uncountOne } from "./counter.ts";

/** How long a day's count is kept: past the day itself, whenever in it the first was counted. */
export const KEEP_DAY_MS = 2 * 86_400_000;

/** The UTC day `at` falls in, such as `2026-12-10`. */
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

const keyOf = (did: Did, action: Counted, at: Date) => `trust-day:${action}:${did}:${utcDay(at)}`;

export function createDailyCounts(client: ValkeyClient): TrustPorts["counter"] {
  return {
    spend: async (did, action, limit, at) => (await countOne(client, keyOf(did, action, at), limit, KEEP_DAY_MS)).ok,
    refund: (did, action, at) => uncountOne(client, keyOf(did, action, at)),
    used: async (did, action, at) => Number((await client.get(keyOf(did, action, at))) ?? 0),
  };
}

/** The same counts in this process alone, for dev and test without Valkey: counts are lost on restart. */
export function createLocalDailyCounts(): TrustPorts["counter"] {
  const counts = new Map<string, number>();
  return {
    spend(did, action, limit, at) {
      const key = keyOf(did, action, at);
      const yesterday = utcDay(new Date(at.getTime() - 86_400_000));
      for (const kept of counts.keys()) if (kept.slice(-10) < yesterday) counts.delete(kept);
      const used = counts.get(key) ?? 0;
      if (used >= limit) return Promise.resolve(false);
      counts.set(key, used + 1);
      return Promise.resolve(true);
    },
    refund(did, action, at) {
      const key = keyOf(did, action, at);
      const used = counts.get(key);
      if (used !== undefined) counts.set(key, Math.max(0, used - 1));
      return Promise.resolve();
    },
    used: (did, action, at) => Promise.resolve(counts.get(keyOf(did, action, at)) ?? 0),
  };
}
