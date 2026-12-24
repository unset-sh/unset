// The agent budget against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { AGENT_CALLS_PER_HOUR } from "../../modules/agents/contracts.ts";
import { createAgentBudget, createLocalAgentBudget } from "./agent-budget.ts";
import { clientOf } from "./client.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("agent-budget.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const client = clientOf({ url, password, timeoutMs: 2_000 });
afterAll(() => client.close());

const keyOf = (userId: string) => `agent-budget:${userId}`;

test("the 300th call in an hour passes and the 301st answers with the seconds left", async () => {
  const spend = createAgentBudget(client, AGENT_CALLS_PER_HOUR);
  const userId = crypto.randomUUID();
  const answers = await Promise.all(Array.from({ length: AGENT_CALLS_PER_HOUR }, () => spend(userId)));
  expect(answers.every((answer) => answer.ok)).toBe(true);
  const over = await spend(userId);
  expect(over.ok).toBe(false);
  expect(over.ok ? 0 : over.retryAfterS).toBeWithin(3590, 3601);
  expect(await spend(crypto.randomUUID())).toEqual({ ok: true });
});

test("the window lasts an hour from the first call, under a key that names the member alone", async () => {
  const spend = createAgentBudget(client, 1);
  const userId = crypto.randomUUID();
  await spend(userId);
  const valkey = new RedisClient(Object.assign(new URL(url), { password }).href);
  try {
    expect(await valkey.send("PTTL", [keyOf(userId)])).toBeWithin(3_590_000, 3_600_001);
    expect(await valkey.send("KEYS", [`agent-budget:${userId}*`])).toEqual([keyOf(userId)]);
    await valkey.send("PEXPIRE", [keyOf(userId), "1"]);
    await Bun.sleep(5);
    expect(await spend(userId)).toEqual({ ok: true });
  } finally {
    valkey.close();
  }
});

test("without Valkey, the process keeps the same window", async () => {
  let now = 0;
  const spend = createLocalAgentBudget(2, () => now);
  expect(await spend("u")).toEqual({ ok: true });
  expect(await spend("u")).toEqual({ ok: true });
  expect(await spend("u")).toEqual({ ok: false, retryAfterS: 3600 });
  now = 3_599_000;
  expect(await spend("u")).toEqual({ ok: false, retryAfterS: 1 });
  now = 3_600_000;
  expect(await spend("u")).toEqual({ ok: true });
  expect(await spend("another")).toEqual({ ok: true });
});
