import { expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { Elysia } from "elysia";
import { createValkeys } from "./create.ts";
import { valkey } from "./plugin.ts";

const base = {
  VALKEY_URL: undefined,
  VALKEY_TIMEOUT_MS: 250,
  VALKEY_PASSWORD: undefined,
  VALKEY_TLS_CA: undefined,
  VALKEY_QUEUE_URL: undefined,
  VALKEY_QUEUE_USER: "queue",
  VALKEY_QUEUE_PASSWORD: undefined,
};

test("without a URL there is no cache or queue and the API is ready", async () => {
  const valkeys = createValkeys(base);
  expect(valkeys.cache).toBeUndefined();
  expect(valkeys.queue).toBeUndefined();
  expect(await valkeys.ready()).toBe(true);
});

test("a cache URL alone serves as the queue too", () => {
  const { cache, queue } = createValkeys({
    ...base,
    VALKEY_URL: "redis://cache.test:6379",
  });
  expect(cache).toEqual({ url: "redis://cache.test:6379", timeoutMs: 250 });
  expect(queue).toBe(cache);
});

test("the cache carries its password and CA only when given", () => {
  const { cache } = createValkeys({
    ...base,
    VALKEY_URL: "rediss://cache.test:6379",
    VALKEY_PASSWORD: new Secret("cache-password"),
    VALKEY_TLS_CA: new Secret("cache-ca"),
  });
  expect(cache).toEqual({
    url: "rediss://cache.test:6379",
    timeoutMs: 250,
    password: "cache-password",
    ca: "cache-ca",
  });
});

test("a queue URL gets its own URL, user and password with the cache timeout and CA", () => {
  const { queue } = createValkeys({
    ...base,
    VALKEY_URL: "rediss://cache.test:6379",
    VALKEY_PASSWORD: new Secret("cache-password"),
    VALKEY_TLS_CA: new Secret("cache-ca"),
    VALKEY_QUEUE_URL: "rediss://queue.test:6379",
    VALKEY_QUEUE_PASSWORD: new Secret("queue-password"),
  });
  expect(queue).toEqual({
    url: "rediss://queue.test:6379",
    timeoutMs: 250,
    username: "queue",
    password: "queue-password",
    ca: "cache-ca",
  });
});

test("a queue without a password or CA omits them", () => {
  const { queue } = createValkeys({
    ...base,
    VALKEY_URL: "redis://cache.test:6379",
    VALKEY_QUEUE_URL: "redis://queue.test:6379",
  });
  expect(queue).toEqual({
    url: "redis://queue.test:6379",
    timeoutMs: 250,
    username: "queue",
  });
});

test("a route sees the readiness probe, never the options that hold the passwords", async () => {
  const valkeys = createValkeys({
    ...base,
    VALKEY_URL: "redis://cache.test:6379",
    VALKEY_PASSWORD: new Secret("cache-password-for-test"),
    VALKEY_QUEUE_URL: "redis://queue.test:6379",
    VALKEY_QUEUE_PASSWORD: new Secret("queue-password-for-test"),
  });
  const app = new Elysia().use(valkey(valkeys)).get("/", ({ valkey: seen }) => JSON.stringify(Object.keys(seen)));
  const body = await (await app.handle(new Request("http://api/"))).text();
  expect(body).toBe(JSON.stringify(["ready"]));
});
