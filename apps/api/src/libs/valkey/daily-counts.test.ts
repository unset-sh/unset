// The daily allowance counts against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { clientOf } from "./client.ts";
import { createDailyCounts, createLocalDailyCounts } from "./daily-counts.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("daily-counts.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const client = clientOf({ url, password, timeoutMs: 2_000 });
afterAll(() => client.close());

const member = () => `did:plc:${crypto.randomUUID()}` as Did;
const LATE = new Date("2026-12-10T23:59:00Z");
const NEXT_DAY = new Date("2026-12-11T00:01:00Z");

for (const [name, make] of [
  ["Valkey", () => createDailyCounts(client)],
  ["one process", createLocalDailyCounts],
] as const) {
  test(`${name}: spends stop at the limit, a refund gives one back, and the next day starts again`, async () => {
    const counts = make();
    const [alice, bob] = [member(), member()];
    const spent = await Promise.all(Array.from({ length: 5 }, () => counts.spend(alice, "friend", 3, LATE)));
    expect(spent.filter(Boolean)).toHaveLength(3);
    expect(await counts.used(alice, "friend", LATE)).toBe(3);
    expect(await counts.spend(alice, "friend", 3, LATE)).toBe(false);
    await counts.refund(alice, "friend", LATE);
    expect(await counts.spend(alice, "friend", 3, LATE)).toBe(true);
    expect(await counts.spend(alice, "follow", 3, LATE)).toBe(true);
    expect(await counts.spend(bob, "friend", 3, LATE)).toBe(true);
    expect(await counts.used(alice, "friend", NEXT_DAY)).toBe(0);
    expect(await counts.spend(alice, "friend", 3, NEXT_DAY)).toBe(true);
  });

  test(`${name}: one given back after midnight returns to the day it was spent on`, async () => {
    const counts = make();
    const alice = member();
    expect(await counts.spend(alice, "upload", 3, LATE)).toBe(true);
    expect(await counts.spend(alice, "upload", 3, NEXT_DAY)).toBe(true);
    await counts.refund(alice, "upload", LATE);
    expect(await counts.used(alice, "upload", NEXT_DAY)).toBe(1);
    expect(await counts.used(alice, "upload", LATE)).toBe(0);
  });
}

test("a day's count is forgotten two days after its first", async () => {
  const alice = member();
  await createDailyCounts(client).spend(alice, "friend", 3, LATE);
  const left = Number(await client.send("PTTL", [`trust-day:friend:${alice}:2026-12-10`]));
  expect(left).toBeWithin(2 * 86_400_000 - 10_000, 2 * 86_400_000 + 1);
});
