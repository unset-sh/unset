// The daily allowance counts against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createDailyCounts, createLocalDailyCounts } from "./daily-counts.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("daily-counts.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const member = () => `did:plc:${crypto.randomUUID()}` as Did;

for (const [name, make] of [
  ["Valkey", (now: () => Date) => createDailyCounts({ url, password, timeoutMs: 2_000 }, now)],
  ["one process", createLocalDailyCounts],
] as const) {
  test(`${name}: spends stop at the limit, a refund gives one back, and the next day starts again`, async () => {
    let clock = new Date("2026-12-10T23:59:00Z");
    const counts = make(() => clock);
    const [alice, bob] = [member(), member()];
    const spent = await Promise.all(Array.from({ length: 5 }, () => counts.spend(alice, "friend", 3)));
    expect(spent.filter(Boolean)).toHaveLength(3);
    expect(await counts.used(alice, "friend")).toBe(3);
    expect(await counts.spend(alice, "friend", 3)).toBe(false);
    await counts.refund(alice, "friend");
    expect(await counts.spend(alice, "friend", 3)).toBe(true);
    expect(await counts.spend(alice, "follow", 3)).toBe(true);
    expect(await counts.spend(bob, "friend", 3)).toBe(true);
    clock = new Date("2026-12-11T00:01:00Z");
    expect(await counts.used(alice, "friend")).toBe(0);
    expect(await counts.spend(alice, "friend", 3)).toBe(true);
  });
}
