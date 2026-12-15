// Run tokens and running places against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { describe, expect, test } from "bun:test";
import type { Manifest } from "@unset-sh/plugin-contract";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { MAX_CALLS, MAX_RUNS_PER_MEMBER, type RunGrant } from "../../domains/plugins/index.ts";
import { clientOf } from "./client.ts";
import { createPluginRuns } from "./plugin-runs.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-runs.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
function member(): Did {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("");
  return parseDid(`did:plc:${id}`) as Did;
}
let clock = Date.now();
const runs = createPluginRuns({ url, password, timeoutMs: 2_000 }, () => clock);
const grant = (expires = clock + 60_000): RunGrant => ({
  member: member(),
  manifest: { name: "notes" } as Manifest,
  package: "p",
  operations: ["sh.unset.plugin.storage.read"],
  expires,
});

describe("plugin runs on Valkey", () => {
  test("a token answers its grant until revoked, and a guess answers nothing", async () => {
    const issued = grant();
    const token = await runs.tokens.issue(issued);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await runs.tokens.spend(token)).toEqual(issued);
    expect(await runs.tokens.spend(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeNull();
    await runs.tokens.revoke(token);
    expect(await runs.tokens.spend(token)).toBeNull();
  });

  test("a token stops at MAX_CALLS and at its deadline", async () => {
    const token = await runs.tokens.issue(grant());
    for (let i = 0; i < MAX_CALLS; i++) expect(await runs.tokens.spend(token)).not.toBeNull();
    expect(await runs.tokens.spend(token)).toBeNull();
    const late = await runs.tokens.issue(grant(clock + 60_000));
    clock += 60_000;
    expect(await runs.tokens.spend(late)).toBeNull();
  });

  test(`a member holds at most ${MAX_RUNS_PER_MEMBER} places, and a given place is free again`, async () => {
    const alice = member();
    for (let i = 0; i < MAX_RUNS_PER_MEMBER; i++) expect(await runs.slots.take(alice, 10_000)).toBe(true);
    expect(await runs.slots.take(alice, 10_000)).toBe(false);
    expect(await runs.slots.take(member(), 10_000)).toBe(true);
    await runs.slots.give(alice);
    expect(await runs.slots.take(alice, 10_000)).toBe(true);
  });

  test("places left taken free themselves after their time", async () => {
    const bob = member();
    for (let i = 0; i < MAX_RUNS_PER_MEMBER; i++) await runs.slots.take(bob, 50);
    await Bun.sleep(120);
    expect(await runs.slots.take(bob, 50)).toBe(true);
  });

  test("a call counter whose write was lost, as when Valkey is out of memory, still expires with its grant", async () => {
    const token = await runs.tokens.issue(grant());
    const calls = `plugin-run-calls:${new Bun.CryptoHasher("sha256").update(token).digest("hex")}`;
    const client = clientOf({ url, password, timeoutMs: 2_000 });
    await client.send("DEL", [calls]);
    expect(await runs.tokens.spend(token)).not.toBeNull();
    expect(Number(await client.send("PTTL", [calls]))).toBeGreaterThan(0);
    await runs.tokens.revoke(token);
    expect(await runs.tokens.spend(token)).toBeNull();
    expect(Number(await client.send("EXISTS", [calls]))).toBe(0);
    client.close();
  });
});
