// Each agent connection's MCP calls in a fixed one-hour window, keyed on the member and a hash of the client id. The
// count and its expiry are set in one script, so no window outlives its hour.
import type { AgentBudget } from "../../modules/agents/contracts.ts";
import { clientOf, type ValkeyOptions } from "./client.ts";

const SPEND = `
local used = redis.call("INCR", KEYS[1])
if redis.call("PTTL", KEYS[1]) < 0 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
return {used, redis.call("PTTL", KEYS[1])}`;

const HOUR_MS = 3_600_000;

const keyOf = (userId: string, clientId: string) =>
  `agent-budget:${userId}:${new Bun.CryptoHasher("sha256").update(clientId).digest("hex")}`;

const answer = (used: number, leftMs: number, limit: number) =>
  used <= limit
    ? ({ ok: true } as const)
    : ({ ok: false, retryAfterS: Math.max(1, Math.ceil(leftMs / 1000)) } as const);

export function createAgentBudget(options: ValkeyOptions, limit: number): AgentBudget {
  const client = clientOf(options);
  return async (userId, clientId) => {
    const [used, leftMs] = (await client.send("EVAL", [SPEND, "1", keyOf(userId, clientId), String(HOUR_MS)])) as [
      number,
      number,
    ];
    return answer(Number(used), Number(leftMs), limit);
  };
}

/** The same budget in this process alone, for a deployment without Valkey: one API process, counts lost on restart. */
export function createLocalAgentBudget(limit: number, now: () => number = Date.now): AgentBudget {
  const windows = new Map<string, { used: number; endsAt: number }>();
  return (userId, clientId) => {
    const at = now();
    for (const [key, window] of windows) if (window.endsAt <= at) windows.delete(key);
    const key = keyOf(userId, clientId);
    const window = windows.get(key) ?? { used: 0, endsAt: at + HOUR_MS };
    window.used += 1;
    windows.set(key, window);
    return Promise.resolve(answer(window.used, window.endsAt - at, limit));
  };
}
