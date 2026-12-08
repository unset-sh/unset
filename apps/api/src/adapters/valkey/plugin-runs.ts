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
        const calls = Number(await client.send("INCR", [callsKey(hash)]));
        const grant = grantOf(await client.get(grantKey(hash)), now());
        if (grant !== null && calls <= MAX_CALLS) return grant;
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
