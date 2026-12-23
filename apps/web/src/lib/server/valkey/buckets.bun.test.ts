// The shared buckets against a real Valkey (`docker compose up -d` locally; tooling's check starts one in CI from
// valkey-image). Like the Postgres tests, it fails, never skips, without one: VALKEY_URL and
// VALKEY_PASSWORD name it.
import { RedisClient } from "bun";
import { randomUUID } from "node:crypto";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { afterAll, describe, expect, test } from "bun:test";
import { createValkeyBuckets } from "./buckets.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("buckets.bun.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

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

function adminUrl(): string {
  const admin = new URL(url as string);
  admin.password = encodeURIComponent(password as string);
  return admin.href;
}

/** The rights both environments give web's user; what one of them says alone would be tested nowhere. */
async function webRights(): Promise<string[]> {
  const environments = new URL("../../../../../../deploy/environments/", import.meta.url);
  const rights = await Promise.all(
    ["k3s-staging/secrets.sh", "staging/README.md"].map(async (file) => {
      const text = await Bun.file(new URL(file, environments)).text();
      return /user web on #.*?(~rl:[^"`]*)["`]/.exec(text)?.[1];
    }),
  );
  if (rights[0] === undefined || rights[0] !== rights[1]) throw new Error("the environments give web different rights");
  return rights[0].split(" ");
}

const bucket = (capacity: number, refillPerSec = 0.001) => ({
  key: `rl:test:${randomUUID()}`,
  capacity,
  refillPerSec,
});

describe("valkey buckets", () => {
  test("takes_until_empty_then_says_how_long_to_wait", async () => {
    const store = await connected();
    const one = bucket(2, 0.5);
    expect(await store.take(one, 1)).toEqual({ ok: true });
    expect(await store.take(one, 1)).toEqual({ ok: true });
    expect(await store.take(one, 1)).toEqual({ ok: false, retryAfterS: 2 });
  });

  test("a_costly_request_takes_its_cost_or_nothing", async () => {
    const store = await connected();
    const one = bucket(10, 0.5);
    expect(await store.take(one, 7)).toEqual({ ok: true });
    expect(await store.take(one, 4)).toEqual({ ok: false, retryAfterS: 2 });
    expect(await store.take(one, 3)).toEqual({ ok: true });
  });

  test("many_at_once_take_exactly_what_is_left", async () => {
    const [a, b] = [await connected(), await connected()];
    const one = bucket(10);
    const verdicts = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).take(one, 1)));
    expect(verdicts.filter((verdict) => verdict.ok)).toHaveLength(10);
  });

  test("refills_bit_by_bit_on_valkeys_clock_not_all_at_once", async () => {
    const store = await connected();
    const slow = bucket(4, 10);
    const taken = async () => {
      let count = 0;
      while ((await store.take(slow, 1)).ok) count += 1;
      return count;
    };
    expect(await taken()).toBeWithin(4, 6);
    // A tenth of a second refills one of the four; a fixed window would give none, or all.
    await Bun.sleep(120);
    expect(await taken()).toBeWithin(1, 4);
  });

  test("a_bucket_leaves_a_minute_after_it_is_full_again", async () => {
    const store = await connected();
    const one = bucket(2, 0.5);
    await store.take(one, 1);
    const client = new RedisClient(adminUrl());
    try {
      expect(await client.pttl(one.key)).toBeWithin(63_000, 64_001);
    } finally {
      client.close();
    }
  });

  test("two_clients_share_one_count", async () => {
    const [a, b] = [await connected(), await connected()];
    const one = bucket(2);
    expect(await a.take(one, 1)).toEqual({ ok: true });
    expect(await b.take(one, 1)).toEqual({ ok: true });
    expect((await a.take(one, 1)).ok).toBe(false);
  });

  test("the_acl_user_of_the_environments_takes_and_can_do_nothing_else", async () => {
    const client = new RedisClient(adminUrl());
    const username = `web-${randomUUID()}`;
    const secret = randomUUID();
    await client.send("ACL", ["SETUSER", username, "on", `>${secret}`, ...(await webRights())]);
    try {
      const web = await connected({ username, password: secret });
      expect(await web.take(bucket(1), 1)).toEqual({ ok: true });
      const asWeb = new URL(url);
      asWeb.username = username;
      asWeb.password = secret;
      const direct = new RedisClient(asWeb.href, { enableOfflineQueue: false });
      const own = "rl:own";
      const foreign = "bull:own";
      try {
        await direct.connect();
        for (const [command, ...args] of [
          ["SCAN", "0"],
          ["FUNCTION", "LOAD", "x"],
          ["SCRIPT", "FLUSH"],
          ["SET", own, "x"],
          ["HSET", foreign, "t", "1"],
          ["PUBLISH", own, "x"],
        ] as const)
          await expect(direct.send(command, [...args]), command).rejects.toThrow(/NOPERM|No permissions/i);
      } finally {
        direct.close();
      }
      const stranger = await connected({ username: `other-${username}`, password: secret });
      await expect(stranger.take(bucket(1), 1)).rejects.toThrow();
    } finally {
      await client.send("ACL", ["DELUSER", username]);
      client.close();
    }
  });

  test("a_wrong_password_or_a_missing_server_rejects", async () => {
    const wrong = await connected({ password: "not-the-password-not-the-password" });
    await expect(wrong.take(bucket(1), 1)).rejects.toThrow();
    const missing = await connected({ url: "redis://127.0.0.1:1/", timeoutMs: 200 });
    await expect(missing.take(bucket(1), 1)).rejects.toThrow();
  });
});

/** A TCP relay in front of Valkey that a test takes away, or whose open connections it silences for good. */
async function relay() {
  const target = new URL(url as string);
  const pairs = new Set<readonly [Socket, Socket]>();
  let server: Server | undefined;
  let port = 0;
  const up = async () => {
    server = createServer((client) => {
      const valkey = connect(Number(target.port || 6379), target.hostname);
      const pair = [client, valkey] as const;
      pairs.add(pair);
      for (const [socket, other] of [pair, [valkey, client] as const]) {
        socket.pipe(other);
        socket.on("error", () => other.destroy());
        socket.on("close", () => (other.destroy(), pairs.delete(pair)));
      }
    });
    const listening = server;
    await new Promise<void>((done) => listening.listen(port, "127.0.0.1", done));
    port = (listening.address() as AddressInfo).port;
  };
  const down = async () => {
    const closed = new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
    for (const [client] of pairs) client.destroy();
    await closed;
  };
  await up();
  return {
    url: `redis://127.0.0.1:${port}`,
    up,
    down,
    /** What is connected now never answers again, as when its host is gone without a word; new connections work. */
    silence: () => {
      for (const [client] of pairs) client.unpipe();
    },
  };
}

/** Takes again, as the next requests do, until one is answered; fails past `withinMs`. */
async function answersAgain(take: () => Promise<unknown>, withinMs: number): Promise<void> {
  const until = performance.now() + withinMs;
  for (;;) {
    try {
      await take();
      return;
    } catch (error) {
      if (performance.now() > until) throw error;
      await Bun.sleep(100);
    }
  }
}

describe("valkey buckets in an outage", () => {
  test("a_take_fails_at_once_while_valkey_is_away_even_for_longer_than_bun_retries_and_counts_again_after", async () => {
    const between = await relay();
    try {
      const store = await connected({ url: between.url, timeoutMs: 250 });
      const one = bucket(3);
      expect(await store.take(one, 1)).toEqual({ ok: true });
      await between.down();
      const until = performance.now() + 40_000;
      while (performance.now() < until) {
        const from = performance.now();
        await expect(store.take(one, 1)).rejects.toThrow();
        expect(performance.now() - from).toBeLessThan(1_000);
        await Bun.sleep(500);
      }
      await between.up();
      await answersAgain(() => store.take(one, 1), 10_000);
      // Nothing asked for during the outage was counted later: one of the three is left.
      expect(await store.take(one, 1)).toEqual({ ok: true });
      expect((await store.take(one, 1)).ok).toBe(false);
    } finally {
      await between.down();
    }
  }, 60_000);

  test("a_connection_that_stops_answering_is_replaced", async () => {
    const between = await relay();
    try {
      const store = await connected({ url: between.url, timeoutMs: 250 });
      expect(await store.take(bucket(1), 1)).toEqual({ ok: true });
      between.silence();
      await expect(store.take(bucket(1), 1)).rejects.toThrow();
      await answersAgain(() => store.take(bucket(1), 1), 10_000);
    } finally {
      await between.down();
    }
  }, 20_000);
});
