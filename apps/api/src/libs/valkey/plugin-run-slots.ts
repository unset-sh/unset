// Each member's running places (domains/plugins `RunSlots`) on Valkey, so every API process that starts runs shares them.
// A sorted set per member holds one lease per run, scored by when it expires, so nothing sweeps and a lost release frees
// itself.
import { MAX_RUNS_PER_MEMBER, type RunSlots } from "../../domains/plugins/index.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

// Drops what expired, by the server's clock, then adds the lease if a place is left. Only a lease that was added moves
// the key's own expiry, to its last lease's.
const TAKE = `
local time = redis.call("TIME")
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now)
if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call("ZADD", KEYS[1], now + tonumber(ARGV[2]), ARGV[1])
redis.call("PEXPIREAT", KEYS[1], redis.call("ZRANGE", KEYS[1], -1, -1, "WITHSCORES")[2])
return 1`;

export function createRunSlots(options: ValkeyOptions): RunSlots {
  const client = clientOf(options);
  const placesKey = (member: string) => `plugin-run-leases:${member}`;
  return {
    async take(member, ttlMs) {
      const lease = crypto.randomUUID();
      const took: unknown = await client.send("EVAL", [
        TAKE,
        "1",
        placesKey(member),
        lease,
        String(ttlMs),
        String(MAX_RUNS_PER_MEMBER),
      ]);
      return Number(took) === 1 ? lease : null;
    },
    async give(member, lease) {
      await client.send("ZREM", [placesKey(member), lease]);
    },
  };
}
