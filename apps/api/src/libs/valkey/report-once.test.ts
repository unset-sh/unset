// The one-open-report rule against a real Valkey; fails, never skips, without one (VALKEY_URL, VALKEY_PASSWORD).
import { expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { clientOf } from "./client.ts";
import { reportOnce } from "./report-once.ts";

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

test("what is kept of a report names neither who sent it nor whom it is about", async () => {
  const valkey = clientOf({ url, password, timeoutMs: 2_000 });
  let sent = 0;
  const report = reportOnce(valkey, async () => (sent++, { ok: true }), 60_000, SECRET);
  const [alice, carol] = [did(), did()];
  const card = { kind: "record" as const, uri: `at://${carol}/sh.unset.card/1`, cid: "bafyreicid" };
  for (const subject of [account(carol), card, account(carol), card]) await report(alice, subject, "spam", undefined);
  expect(sent).toBe(2);
  for (const member of [alice, carol]) expect(await valkey.send("KEYS", [`*${member}*`])).toEqual([]);
});
