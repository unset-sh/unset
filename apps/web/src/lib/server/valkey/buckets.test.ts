// The shared buckets against a real Valkey (`docker compose up -d` locally; tooling's check starts one in CI from
// valkey-image). Like the Postgres and OpenFGA tests, it fails, never skips, without one: VALKEY_URL and
// VALKEY_PASSWORD name it.
import { RedisClient } from "bun";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { createValkeyBuckets } from "./buckets.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("buckets.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const open: { close(): void }[] = [];
async function connected(options: { url?: string; username?: string; password?: string; timeoutMs?: number } = {}) {
  const buckets = createValkeyBuckets({
    url: options.url ?? (url as string),
    ...(options.username === undefined ? {} : { username: options.username }),
    password: options.password ?? (password as string),
    timeoutMs: options.timeoutMs ?? 1_000,
  });
  open.push(buckets);
  await buckets.ready();
  return buckets;
}
afterAll(() => {
  for (const buckets of open) buckets.close();
});

const bucket = (capacity: number, refillPerSec = 0.001) => ({
  key: `rl:test:${randomUUID()}`,
  capacity,
  refillPerSec,
});

describe("valkey buckets", () => {
  test("takes_until_empty_then_says_how_long_to_wait", async () => {
    const store = await connected();
    const one = bucket(2, 0.5);
    expect(await store.take([one])).toEqual({ ok: true });
    expect(await store.take([one])).toEqual({ ok: true });
    expect(await store.take([one])).toEqual({ ok: false, retryAfterS: 2 });
  });

  test("all_or_nothing_across_buckets", async () => {
    const store = await connected();
    const roomy = bucket(10);
    const tight = bucket(1);
    expect(await store.take([roomy, tight])).toEqual({ ok: true });
    expect((await store.take([roomy, tight])).ok).toBe(false);
    // The refused take spent nothing from the roomy bucket: 9 are left.
    for (let i = 0; i < 9; i += 1) expect(await store.take([roomy])).toEqual({ ok: true });
    expect((await store.take([roomy])).ok).toBe(false);
  });

  test("refills_on_valkeys_clock", async () => {
    const store = await connected();
    const fast = bucket(1, 20);
    expect(await store.take([fast])).toEqual({ ok: true });
    expect((await store.take([fast])).ok).toBe(false);
    await new Promise((done) => setTimeout(done, 120));
    expect(await store.take([fast])).toEqual({ ok: true });
  });

  test("two_clients_share_one_count", async () => {
    const [a, b] = [await connected(), await connected()];
    const one = bucket(2);
    expect(await a.take([one])).toEqual({ ok: true });
    expect(await b.take([one])).toEqual({ ok: true });
    expect((await a.take([one])).ok).toBe(false);
  });

  test("an_acl_user_limited_to_rl_keys_takes", async () => {
    const admin = new URL(url as string);
    admin.password = encodeURIComponent(password as string);
    const client = new RedisClient(admin.href);
    const username = `web-${randomUUID()}`;
    const secret = randomUUID();
    await client.send("ACL", ["SETUSER", username, "on", `>${secret}`, "~rl:*", "+@all", "-@dangerous"]);
    try {
      const web = await connected({ username, password: secret });
      expect(await web.take([bucket(1)])).toEqual({ ok: true });
      const stranger = await connected({ username: `other-${username}`, password: secret });
      await expect(stranger.take([bucket(1)])).rejects.toThrow();
    } finally {
      await client.send("ACL", ["DELUSER", username]);
      client.close();
    }
  });

  test("a_wrong_password_or_a_missing_server_rejects", async () => {
    const wrong = await connected({ password: "not-the-password-not-the-password" });
    await expect(wrong.take([bucket(1)])).rejects.toThrow();
    const missing = await connected({ url: "redis://127.0.0.1:1/", timeoutMs: 200 });
    await expect(missing.take([bucket(1)])).rejects.toThrow();
  });
});
