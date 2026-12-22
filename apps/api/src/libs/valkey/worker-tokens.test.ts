// The worker's jtis and token hashes against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import { clientOf } from "./client.ts";
import { createWorkerTokenStore } from "./worker-tokens.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("worker-tokens.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const store = createWorkerTokenStore(clientOf({ url, password, timeoutMs: 2_000 }));
const unique = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");

test("a jti burns once, and a token hash answers its scope until it expires", async () => {
  const jti = unique();
  expect(await store.burn(jti, 60_000)).toBe(true);
  expect(await store.burn(jti, 60_000)).toBe(false);
  const hash = unique();
  expect(await store.scopeOf(hash)).toBeNull();
  await store.put(hash, "plugin-worker", 50);
  expect(await store.scopeOf(hash)).toBe("plugin-worker");
  await Bun.sleep(100);
  expect(await store.scopeOf(hash)).toBeNull();
});
