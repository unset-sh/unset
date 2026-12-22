// Each agent connection's MCP calls in a fixed one-hour window that starts with its first, keyed on the member and a
// hash of the client id.
import type { AgentBudget } from "../../modules/agents/contracts.ts";
import type { ValkeyClient } from "./client.ts";
import { countOne } from "./counter.ts";

const HOUR_MS = 3_600_000;

const keyOf = (userId: string, clientId: string) =>
  `agent-budget:${userId}:${new Bun.CryptoHasher("sha256").update(clientId).digest("hex")}`;

const refused = (leftMs: number) => ({ ok: false, retryAfterS: Math.max(1, Math.ceil(leftMs / 1000)) }) as const;

export function createAgentBudget(client: ValkeyClient, limit: number): AgentBudget {
  return async (userId, clientId) => {
    const counted = await countOne(client, keyOf(userId, clientId), limit, HOUR_MS);
    return counted.ok ? counted : refused(counted.leftMs);
  };
}

/** The same budget in this process alone, for dev and test without Valkey: counts are lost on restart. */
export function createLocalAgentBudget(limit: number, now: () => number = Date.now): AgentBudget {
  const windows = new Map<string, { used: number; endsAt: number }>();
  return (userId, clientId) => {
    const at = now();
    for (const [key, window] of windows) if (window.endsAt <= at) windows.delete(key);
    const key = keyOf(userId, clientId);
    const window = windows.get(key) ?? { used: 0, endsAt: at + HOUR_MS };
    if (window.used >= limit) return Promise.resolve(refused(window.endsAt - at));
    window.used += 1;
    windows.set(key, window);
    return Promise.resolve({ ok: true });
  };
}
