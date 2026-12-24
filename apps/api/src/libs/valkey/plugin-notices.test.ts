// The notice limit against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, expect, test } from "bun:test";
import { clientOf } from "./client.ts";
import { createNoticeLimit } from "./plugin-notices.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-notices.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const client = clientOf({ url, password, timeoutMs: 2_000 });
afterAll(() => client.close());

test("notices count when sent, per member and title, and stop at the limit", async () => {
  const spend = createNoticeLimit(client, 3);
  const alice = `did:plc:${crypto.randomUUID()}`;
  const bob = `did:plc:${crypto.randomUUID()}`;
  const results = await Promise.all(Array.from({ length: 6 }, () => spend(alice, "Notes")));
  expect(results.filter(Boolean)).toHaveLength(3);
  expect(await spend(alice, "Notes")).toBe(false);
  expect(await spend(alice, "Other")).toBe(true);
  expect(await spend(bob, "Notes")).toBe(true);
});

test("notices, bookmarks and stored values each count apart", async () => {
  const alice = `did:plc:${crypto.randomUUID()}`;
  for (const counter of ["plugin-notices", "plugin-bookmarks", "plugin-values"] as const) {
    const spend = createNoticeLimit(client, 1, counter);
    expect([counter, await spend(alice, "notes"), await spend(alice, "notes")]).toEqual([counter, true, false]);
  }
});

test("a full count left without an expiry stops the plugin for an hour, not for ever", async () => {
  const alice = `did:plc:${crypto.randomUUID()}`;
  const key = `plugin-notices:${alice}:${new Bun.CryptoHasher("sha256").update("Notes").digest("hex")}`;
  await client.send("SET", [key, "3"]);
  expect(await createNoticeLimit(client, 3)(alice, "Notes")).toBe(false);
  expect(Number(await client.send("PTTL", [key]))).toBeWithin(3_590_000, 3_600_001);
});
