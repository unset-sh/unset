// The one counter every limit here uses, against a real Valkey; fails, never skips, without one (VALKEY_URL,
// VALKEY_PASSWORD).
import { afterAll, expect, test } from "bun:test";
import { clientOf } from "./client.ts";
import { countOne, uncountOne } from "./counter.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("counter.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const client = clientOf({ url, password, timeoutMs: 2_000 });
const other = clientOf({ url, password, timeoutMs: 2_000 });
afterAll(() => {
  client.close();
  other.close();
});
const MINUTE_MS = 60_000;
const newKey = () => `counter-test:${crypto.randomUUID()}`;
const expiryOf = async (key: string) => Number(await client.send("PTTL", [key]));

test("a hundred at once from two processes count exactly the limit, and what is refused adds nothing", async () => {
  const key = newKey();
  const asked = Array.from({ length: 100 }, (_, i) => countOne(i % 2 ? client : other, key, 7, MINUTE_MS));
  const counted = await Promise.all(asked);
  expect(counted.filter((each) => each.ok)).toHaveLength(7);
  expect(await client.get(key)).toBe("7");
});

test("the window starts with the first and nothing after it, counted or refused, moves its end", async () => {
  const key = newKey();
  await countOne(client, key, 2, 1_000);
  await countOne(client, key, 2, MINUTE_MS);
  const refused = await countOne(client, key, 2, MINUTE_MS);
  expect(refused.ok ? null : refused.leftMs).toBeWithin(1, 1_001);
  expect(await expiryOf(key)).toBeWithin(1, 1_001);
  while ((await expiryOf(key)) >= 0) await Bun.sleep(20);
  expect(await countOne(client, key, 2, MINUTE_MS)).toEqual({ ok: true });
  expect(await expiryOf(key)).toBeWithin(MINUTE_MS - 2_000, MINUTE_MS + 1);
});

test("a count left without an expiry ends one window later, below the limit and at it", async () => {
  const [below, full] = [newKey(), newKey()];
  await client.send("SET", [below, "1"]);
  await client.send("SET", [full, "3"]);
  expect(await countOne(client, below, 3, MINUTE_MS)).toEqual({ ok: true });
  expect(await expiryOf(below)).toBeWithin(MINUTE_MS - 2_000, MINUTE_MS + 1);
  expect(await countOne(client, full, 3, 200)).toEqual({ ok: false, leftMs: 200 });
  while ((await expiryOf(full)) >= 0) await Bun.sleep(20);
  expect(await countOne(client, full, 3, MINUTE_MS)).toEqual({ ok: true });
});

test("one taken back makes room for one, keeps the window's end, and never goes below none or makes a count", async () => {
  const [key, gone] = [newKey(), newKey()];
  await countOne(client, key, 1, MINUTE_MS);
  await uncountOne(client, key);
  await uncountOne(client, key);
  expect(await client.get(key)).toBe("0");
  expect(await expiryOf(key)).toBeWithin(1, MINUTE_MS + 1);
  expect((await countOne(client, key, 1, MINUTE_MS)).ok).toBe(true);
  expect((await countOne(client, key, 1, MINUTE_MS)).ok).toBe(false);
  await uncountOne(client, gone);
  expect(await client.get(gone)).toBeNull();
});
