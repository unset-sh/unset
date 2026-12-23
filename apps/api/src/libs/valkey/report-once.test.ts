// The one-open-report rule against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { clientOf } from "./client.ts";
import { reportOnce } from "./report-once.ts";
import { Relay } from "./test-relay.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("report-once.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const SECRET = "s".repeat(32);
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const did = () =>
  parseDid(`did:plc:${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("")}`) as Did;

const account = (did: Did) => ({ kind: "account" as const, did });

test("a second report of the same account by the same member is not forwarded, and a failed one can be sent again", async () => {
  const forwarded: string[] = [];
  let fail = true;
  const report = reportOnce(
    clientOf({ url, password, timeoutMs: 2_000 }),
    async (_did, subject) => {
      forwarded.push(subject.kind === "account" ? subject.did : subject.uri);
      return fail ? { ok: false, failure: "pds_unreachable" } : { ok: true };
    },
    60_000,
    SECRET,
    { warn: () => {} },
  );
  const [alice, bob, carol, dave] = [did(), did(), did(), did()];
  expect(await report(alice, account(carol), "spam", undefined)).toEqual({ ok: false, failure: "pds_unreachable" });
  fail = false;
  expect(await report(alice, account(carol), "spam", undefined)).toEqual({ ok: true });
  expect(await report(alice, account(carol), "harassment", "again")).toEqual({ ok: true });
  expect(await report(bob, account(carol), "spam", undefined)).toEqual({ ok: true });
  expect(await report(alice, account(dave), "spam", undefined)).toEqual({ ok: true });
  expect(forwarded).toEqual([carol, carol, carol, dave]);
});

test("a failed report that never learnt whether it holds the claim leaves another's in place", async () => {
  const relay = new Relay(url);
  await relay.up();
  const warned: unknown[] = [];
  const log = { warn: (event: string, fields?: object) => void warned.push([event, fields]) };
  try {
    let sent = 0;
    const [alice, carol] = [did(), did()];
    const direct = reportOnce(
      clientOf({ url, password, timeoutMs: 2_000 }),
      async () => (sent++, { ok: true }),
      60_000,
      SECRET,
      log,
    );
    expect(await direct(alice, account(carol), "spam", undefined)).toEqual({ ok: true });
    const failing = clientOf({ url: relay.url, password, timeoutMs: 300 });
    let then = () => Promise.resolve();
    const unsure = reportOnce(
      failing,
      async () => (await then(), { ok: false, failure: "pds_unreachable" }),
      60_000,
      SECRET,
      log,
    );
    const failed = { ok: false, failure: "pds_unreachable" } as const;
    // The answer to its claim is lost, and Valkey is back by the time its report fails.
    await failing.ping();
    relay.mode = "deaf";
    then = async () => void (relay.mode = "open");
    expect(await unsure(alice, account(carol), "spam", undefined)).toEqual(failed);
    expect(warned).toEqual([]);
    // Valkey gone altogether changes nothing about what the member is told, and leaves a line.
    then = () => relay.down();
    expect(await unsure(alice, account(did()), "spam", undefined)).toEqual(failed);
    expect(warned).toEqual([["report.claim_kept", { kind: expect.any(String) }]]);
    expect(await direct(alice, account(carol), "spam", undefined)).toEqual({ ok: true });
    expect(sent).toBe(1);
  } finally {
    await relay.down();
  }
});

test("what is kept of a report names neither who sent it nor whom it is about", async () => {
  const valkey = clientOf({ url, password, timeoutMs: 2_000 });
  let sent = 0;
  const report = reportOnce(valkey, async () => (sent++, { ok: true }), 60_000, SECRET, { warn: () => {} });
  const [alice, carol] = [did(), did()];
  const card = { kind: "record" as const, uri: `at://${carol}/sh.unset.card/1`, cid: "bafyreicid" };
  for (const subject of [account(carol), card, account(carol), card]) await report(alice, subject, "spam", undefined);
  expect(sent).toBe(2);
  for (const member of [alice, carol]) expect(await valkey.send("KEYS", [`*${member}*`])).toEqual([]);
});
