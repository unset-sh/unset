// Members' running places against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { MAX_RUNS_PER_MEMBER } from "../../modules/plugins/broker.ts";
import { clientOf } from "./client.ts";
import { createRunSlots } from "./plugin-run-slots.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-run-slots.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function member(): Did {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("");
  return parseDid(`did:plc:${id}`) as Did;
}
const slots = createRunSlots(clientOf({ url, password, timeoutMs: 2_000 }));

/** Takes every place of `who`, and answers their leases. */
const takeAll = async (who: Did, ttlMs: number) => {
  const leases: (string | null)[] = [];
  while (leases.length < MAX_RUNS_PER_MEMBER) leases.push(await slots.take(who, ttlMs));
  return leases.map(String);
};

describe("running places on Valkey", () => {
  test(`a member holds at most ${MAX_RUNS_PER_MEMBER} places, and a given place is free again`, async () => {
    const alice = member();
    const [first = ""] = await takeAll(alice, 10_000);
    expect(await slots.take(alice, 10_000)).toBeNull();
    expect(await slots.take(member(), 10_000)).toBeString();
    await slots.give(alice, first);
    expect(await slots.take(alice, 10_000)).toBeString();
    expect(await slots.take(alice, 10_000)).toBeNull();
  });

  test("a place left taken frees itself after its time, however often another is asked for meanwhile", async () => {
    const bob = member();
    await takeAll(bob, 400);
    const until = Date.now() + 450;
    while (Date.now() < until) {
      await slots.give(bob, String(await slots.take(bob, 400)));
      await Bun.sleep(20);
    }
    expect(await slots.take(bob, 400)).toBeString();
  });

  test("a place left taken frees itself while the member's other runs go on", async () => {
    const dave = member();
    await slots.take(dave, 100);
    const others: (string | null)[] = [];
    while (others.length < MAX_RUNS_PER_MEMBER - 1) others.push(await slots.take(dave, 10_000));
    expect(await slots.take(dave, 10_000)).toBeNull();
    await Bun.sleep(150);
    expect(await slots.take(dave, 10_000)).toBeString();
    expect(await slots.take(dave, 10_000)).toBeNull();
  });

  test("giving a place back frees that place alone, even twice or after another run took it", async () => {
    const carol = member();
    const [first = ""] = await takeAll(carol, 10_000);
    await Promise.all([slots.give(carol, first), slots.give(carol, first)]);
    expect(await slots.take(carol, 10_000)).toBeString();
    await slots.give(carol, first);
    expect(await slots.take(carol, 10_000)).toBeNull();
  });
});
