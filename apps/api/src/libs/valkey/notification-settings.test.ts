// Delivery's settings copies against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { clientOf } from "./client.ts";
import {
  createLocalSettingsCache,
  createSettingsCache,
  READ_TTL_MS,
  UNREADABLE_TTL_MS,
} from "./notification-settings.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password)
  throw new Error("notification-settings.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const member = () => `did:plc:${crypto.randomUUID()}` as Did;

for (const [name, make] of [
  ["Valkey", () => createSettingsCache(clientOf({ url, password, timeoutMs: 2_000 }))],
  ["one process", () => createLocalSettingsCache()],
] as const) {
  test(`${name}: a copy reads back as written, and a dropped one is gone`, async () => {
    const cache = make();
    const [alice, bob] = [member(), member()];
    expect(await cache.get(alice)).toBeNull();
    await cache.put(alice, {
      kind: "read",
      settings: new Map([
        ["people", { show: false, badge: true }],
        ["plugin:hello", { show: true, badge: false }],
      ]),
    });
    await cache.put(bob, { kind: "unreadable" });
    const read = await cache.get(alice);
    expect(read?.kind === "read" ? [...read.settings] : null).toEqual([
      ["people", { show: false, badge: true }],
      ["plugin:hello", { show: true, badge: false }],
    ]);
    expect(await cache.get(bob)).toEqual({ kind: "unreadable" });
    await cache.drop(alice);
    expect(await cache.get(alice)).toBeNull();
  });

  test(`${name}: a read in flight when the copy is dropped cannot fill it again; a save can`, async () => {
    const cache = make();
    const alice = member();
    await cache.put(alice, { kind: "read", settings: new Map() });
    await cache.drop(alice);
    expect(await cache.get(alice)).toBeNull();
    await cache.fill(alice, { kind: "read", settings: new Map() });
    expect(await cache.get(alice)).toBeNull();
    await cache.put(alice, { kind: "unreadable" });
    expect(await cache.get(alice)).toEqual({ kind: "unreadable" });
  });

  test(`${name}: a fill never replaces a saved copy`, async () => {
    const cache = make();
    const alice = member();
    await cache.fill(alice, { kind: "unreadable" });
    expect(await cache.get(alice)).toEqual({ kind: "unreadable" });
    await cache.put(alice, { kind: "read", settings: new Map([["people", { show: false, badge: true }]]) });
    await cache.fill(alice, { kind: "read", settings: new Map() });
    const read = await cache.get(alice);
    expect(read?.kind === "read" ? [...read.settings] : null).toEqual([["people", { show: false, badge: true }]]);
  });
}

test("one process: a copy expires, sooner when the space could not be read", async () => {
  let clock = 0;
  const cache = createLocalSettingsCache(() => clock);
  const [alice, bob] = [member(), member()];
  await cache.put(alice, { kind: "read", settings: new Map() });
  await cache.put(bob, { kind: "unreadable" });
  clock = UNREADABLE_TTL_MS + 1;
  expect(await cache.get(bob)).toBeNull();
  expect(await cache.get(alice)).not.toBeNull();
  clock = READ_TTL_MS + 1;
  expect(await cache.get(alice)).toBeNull();
});
