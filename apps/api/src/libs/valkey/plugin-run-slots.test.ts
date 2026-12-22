// Members' running places against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { MAX_RUNS_PER_MEMBER } from "../../domains/plugins/index.ts";
import { createRunSlots } from "./plugin-run-slots.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-run-slots.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function member(): Did {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("");
  return parseDid(`did:plc:${id}`) as Did;
}
const slots = createRunSlots({ url, password, timeoutMs: 2_000 });

describe("running places on Valkey", () => {
  test(`a member holds at most ${MAX_RUNS_PER_MEMBER} places, and a given place is free again`, async () => {
    const alice = member();
    for (let i = 0; i < MAX_RUNS_PER_MEMBER; i++) expect(await slots.take(alice, 10_000)).toBe(true);
    expect(await slots.take(alice, 10_000)).toBe(false);
    expect(await slots.take(member(), 10_000)).toBe(true);
    await slots.give(alice);
    expect(await slots.take(alice, 10_000)).toBe(true);
  });

  test("places left taken free themselves after their time", async () => {
    const bob = member();
    for (let i = 0; i < MAX_RUNS_PER_MEMBER; i++) await slots.take(bob, 50);
    await Bun.sleep(120);
    expect(await slots.take(bob, 50)).toBe(true);
  });
});
