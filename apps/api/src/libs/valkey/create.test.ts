// Which Valkey each half of the API reaches, against a real one behind a relay that counts connections; fails, never
// skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { afterEach, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import type { ValkeyClient } from "./client.ts";
import { createValkeys } from "./create.ts";
import { Relay } from "./test-relay.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("create.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const base = {
  VALKEY_URL: undefined,
  VALKEY_TIMEOUT_MS: 2_000,
  VALKEY_PASSWORD: undefined,
  VALKEY_TLS_CA: undefined,
  VALKEY_QUEUE_URL: undefined,
  VALKEY_QUEUE_USER: "default",
  VALKEY_QUEUE_PASSWORD: undefined,
};

const relays: Relay[] = [];
afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.down();
});
async function startRelay(): Promise<Relay> {
  const relay = new Relay(url as string);
  await relay.up();
  relays.push(relay);
  return relay;
}

test("without a URL there is no cache or queue and the API is ready", async () => {
  const valkeys = createValkeys(base);
  expect(valkeys.cache).toBeUndefined();
  expect(valkeys.queue).toBeUndefined();
  expect(valkeys.queueOptions).toBeUndefined();
  expect(await valkeys.ready()).toBe(true);
});

test("a cache URL alone serves as the queue too, over one connection", async () => {
  const relay = await startRelay();
  const valkeys = createValkeys({ ...base, VALKEY_URL: relay.url, VALKEY_PASSWORD: new Secret(password) });
  expect(valkeys.queue).toBe(valkeys.cache);
  await Promise.all([valkeys.cache?.ping(), valkeys.queue?.ping(), valkeys.ready()]);
  expect(relay.connections).toBe(1);
  valkeys.cache?.close();
});

test("the cache and the queue each get one connection, with their own passwords, however many use them", async () => {
  const [cacheRelay, queueRelay] = [await startRelay(), await startRelay()];
  const valkeys = createValkeys({
    ...base,
    VALKEY_URL: cacheRelay.url,
    VALKEY_PASSWORD: new Secret("not-the-password"),
    VALKEY_QUEUE_URL: queueRelay.url,
    VALKEY_QUEUE_PASSWORD: new Secret(password),
  });
  await Promise.all(Array.from({ length: 20 }, () => valkeys.queue?.ping()));
  // Ready asks the queue only: the API serves without its cache.
  expect(await valkeys.ready()).toBe(true);
  expect([cacheRelay.connections, queueRelay.connections]).toEqual([0, 1]);
  await expect(valkeys.cache?.ping()).rejects.toThrow();
  await queueRelay.down();
  expect(await valkeys.ready()).toBe(true);
  valkeys.queue?.close();
});

/** Puts another server behind the relay: the open connection ends, and the client has reached the new one. */
async function replaced(relay: Relay, client: ValkeyClient | undefined) {
  const before = relay.connections;
  relay.cut();
  const until = performance.now() + 5_000;
  while ((await client?.ping().catch(() => null)) !== "PONG" || relay.connections === before) {
    if (performance.now() > until) throw new Error("the client never reached the new server");
    await Bun.sleep(20);
  }
}

test("a queue too old to count is not ready although it answers, and one put in its place is asked again", async () => {
  const [cacheRelay, queueRelay] = [await startRelay(), await startRelay()];
  queueRelay.lacks = "INCREX";
  const valkeys = createValkeys({
    ...base,
    VALKEY_URL: cacheRelay.url,
    VALKEY_PASSWORD: new Secret(password),
    VALKEY_QUEUE_URL: queueRelay.url,
    VALKEY_QUEUE_PASSWORD: new Secret(password),
  });
  expect(await valkeys.queue?.ping()).toBe("PONG");
  expect(await valkeys.ready()).toBe(false);
  expect(await valkeys.ready()).toBe(false);
  queueRelay.lacks = undefined;
  await replaced(queueRelay, valkeys.queue);
  expect(await valkeys.ready()).toBe(true);
  queueRelay.lacks = "INCREX";
  await replaced(queueRelay, valkeys.queue);
  expect(await valkeys.ready()).toBe(false);
  // Going silent does not make the old one good enough.
  queueRelay.mode = "mute";
  expect(await valkeys.ready()).toBe(false);
  valkeys.queue?.close();
});

test("a queue that counts is ready beside an older cache, and is asked for the command once per connection", async () => {
  const [cacheRelay, queueRelay] = [await startRelay(), await startRelay()];
  cacheRelay.lacks = "INCREX";
  const valkeys = createValkeys({
    ...base,
    VALKEY_URL: cacheRelay.url,
    VALKEY_PASSWORD: new Secret(password),
    VALKEY_QUEUE_URL: queueRelay.url,
    VALKEY_QUEUE_PASSWORD: new Secret(password),
  });
  expect(await valkeys.cache?.ping()).toBe("PONG");
  for (let i = 0; i < 5; i += 1) expect(await valkeys.ready()).toBe(true);
  expect(queueRelay.sent.split("INCREX").length - 1).toBe(1);
  valkeys.cache?.close();
  valkeys.queue?.close();
});

test("those who ask while the queue is being asked share its answer, and the next one asks anew", async () => {
  const relay = await startRelay();
  const valkeys = createValkeys({ ...base, VALKEY_URL: relay.url, VALKEY_PASSWORD: new Secret(password) });
  expect(await valkeys.ready()).toBe(true);
  const pings = () => relay.sent.split("PING").length - 1;
  const before = pings();
  relay.mode = "late";
  const asked = [valkeys.ready(), valkeys.queueAway(), valkeys.ready(), valkeys.queueAway()];
  await Bun.sleep(100);
  relay.mode = "open";
  expect(await Promise.all(asked)).toEqual([true, false, true, false]);
  expect(pings() - before).toBe(1);
  relay.mode = "mute";
  expect(await valkeys.queueAway()).toBe(true);
  relay.mode = "open";
  await Bun.sleep(50);
  expect(await valkeys.queueAway()).toBe(false);
  expect(pings() - before).toBe(3);
  valkeys.cache?.close();
});

test("a queue URL gets its own URL, user and password with the cache timeout and CA", () => {
  const { queueOptions } = createValkeys({
    ...base,
    VALKEY_URL: "rediss://cache.test:6379",
    VALKEY_PASSWORD: new Secret("cache-password"),
    VALKEY_TLS_CA: new Secret("cache-ca"),
    VALKEY_QUEUE_URL: "rediss://queue.test:6379",
    VALKEY_QUEUE_USER: "queue",
    VALKEY_QUEUE_PASSWORD: new Secret("queue-password"),
  });
  expect(queueOptions).toEqual({
    url: "rediss://queue.test:6379",
    timeoutMs: 2_000,
    username: "queue",
    password: "queue-password",
    ca: "cache-ca",
  });
});

test("the cache's own URL, password and CA serve the queue when it has none", () => {
  const { queueOptions } = createValkeys({
    ...base,
    VALKEY_URL: "rediss://cache.test:6379",
    VALKEY_PASSWORD: new Secret("cache-password"),
    VALKEY_TLS_CA: new Secret("cache-ca"),
  });
  expect(queueOptions).toEqual({
    url: "rediss://cache.test:6379",
    timeoutMs: 2_000,
    password: "cache-password",
    ca: "cache-ca",
  });
});

test("a queue without a password or CA omits them", () => {
  const { queueOptions } = createValkeys({
    ...base,
    VALKEY_URL: "redis://cache.test:6379",
    VALKEY_QUEUE_URL: "redis://queue.test:6379",
  });
  expect(queueOptions).toEqual({ url: "redis://queue.test:6379", timeoutMs: 2_000, username: "default" });
});
