import { expect, test } from "bun:test";
import { answers } from "./client.ts";

test("valkey answers when PING replies, and not when it is refused or too slow", async () => {
  expect(await answers({ ping: async () => "PONG" }, 50)).toBe(true);
  expect(await answers({ ping: () => Promise.reject(new Error("ECONNREFUSED")) }, 50)).toBe(false);
  expect(await answers({ ping: () => new Promise(() => {}) }, 20)).toBe(false);
});
