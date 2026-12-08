// Plugin run tokens and each member's running places (domains/plugins `RunTokens`, `RunSlots`) on Valkey, so the API
// that answers a plugin's calls and the plugin worker that starts scheduled runs share them. A token is a bearer
// credential, so only its SHA-256 names keys. A grant and its call count expire with the run's deadline, and a
// member's places with the longest run's, so nothing sweeps and a lost release frees itself.
import {
  MAX_CALLS,
  MAX_RUNS_PER_MEMBER,
  newRunToken,
  type RunGrant,
  type RunSlots,
  type RunTokens,
} from "../../domains/plugins/index.ts";
import { parseDid } from "../../domains/identity/index.ts";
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

// Counts a call against its run's grant in one step. A missing grant counts nothing, so no counter is made without one;
// a counter made here (its first write was lost) takes the grant's expiry, so none outlives its run.
const SPEND = `
local grant = redis.call("GET", KEYS[1])
if not grant then
  redis.call("DEL", KEYS[2])
  return false
end
local calls = redis.call("INCR", KEYS[2])
if redis.call("PTTL", KEYS[2]) < 0 then
  local left = redis.call("PTTL", KEYS[1])
  if left > 0 then redis.call("PEXPIRE", KEYS[2], left) else redis.call("PEXPIRE", KEYS[2], 1) end
end
return {grant, calls}`;

const hashOf = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

const grantOf = (text: string | null, now: number): RunGrant | null => {
  if (text === null) return null;
  const raw = JSON.parse(text) as RunGrant;
  if (parseDid(raw.member) === null || typeof raw.expires !== "number" || raw.expires <= now) return null;
  return raw;
};

export function createPluginRuns(
  options: ValkeyOptions,
  now: () => number = Date.now,
): { tokens: RunTokens; slots: RunSlots } {
  const client = clientOf(options);
  const grantKey = (hash: string) => `plugin-run:${hash}`;
  const callsKey = (hash: string) => `plugin-run-calls:${hash}`;
  const placesKey = (member: string) => `plugin-runs:${member}`;
  return {
    tokens: {
      async issue(grant) {
        const token = newRunToken();
        const hash = hashOf(token);
        const ttl = String(Math.max(1, grant.expires - now()));
        await client.send("SET", [grantKey(hash), JSON.stringify(grant), "PX", ttl]);
        await client.send("SET", [callsKey(hash), "0", "PX", ttl]);
        return token;
      },
      async spend(token) {
        const hash = hashOf(token);
        const found = (await client.send("EVAL", [SPEND, "2", grantKey(hash), callsKey(hash)])) as
          [string, number] | null;
        if (found === null) return null;
        const grant = grantOf(found[0], now());
        if (grant !== null && Number(found[1]) <= MAX_CALLS) return grant;
        await client.send("DEL", [grantKey(hash), callsKey(hash)]);
        return null;
      },
      async revoke(token) {
        const hash = hashOf(token);
        await client.send("DEL", [grantKey(hash), callsKey(hash)]);
      },
    },
    slots: {
      async take(member, ttlMs) {
        const took = await client.send("EVAL", [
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
    },
  };
}
