// Each member's running places (domains/plugins `RunSlots`) on Valkey, so every API process that starts runs shares them.
// A member's places expire with the longest run's deadline, so nothing sweeps and a lost release frees itself.
import { MAX_RUNS_PER_MEMBER, type RunSlots } from "../../domains/plugins/index.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

// Counts the member's run in and gives its TTL in one step, so no crash between them leaves a count that never expires.
const TAKE = `
local taken = redis.call("INCR", KEYS[1])
redis.call("PEXPIRE", KEYS[1], ARGV[1])
if taken > tonumber(ARGV[2]) then
  redis.call("DECR", KEYS[1])
  return 0
end
return 1`;

export function createRunSlots(options: ValkeyOptions): RunSlots {
  const client = clientOf(options);
  const placesKey = (member: string) => `plugin-runs:${member}`;
  return {
    async take(member, ttlMs) {
      const took: unknown = await client.send("EVAL", [
        TAKE,
        "1",
        placesKey(member),
        String(ttlMs),
        String(MAX_RUNS_PER_MEMBER),
      ]);
      return Number(took) === 1;
    },
    async give(member) {
      const key = placesKey(member);
      if (Number(await client.send("DECR", [key])) <= 0) await client.send("DEL", [key]);
    },
  };
}
