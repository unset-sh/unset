// Someone who deleted their unset account, kept their records on their PDS and signs in again: until they agree to the
// terms they are as absent as before, whatever runs meanwhile. Through the routes, against real Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { type SetupApp, startSetupApp } from "./test-setup-app.ts";

const PROFILE = {
  $type: "sh.unset.actor.profile",
  displayName: "Before",
  createdAt: "2026-12-01T12:00:00.000Z",
  avatar: {
    $type: "blob",
    ref: { $link: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
    mimeType: "image/webp",
    size: 1,
  },
};
const PAGE = { $type: "sh.unset.actor.page", createdAt: "2026-12-01T12:00:00.000Z", visibility: "public" };
const ABSENT = { page: 404, searched: false, picture: 404, declaration: false, inbox: false };
const BACK = { page: "open", searched: true, picture: 200, declaration: true, inbox: true };

let postgres: TestPostgres;
let database: string;
let pds: TestPds;
let member: PdsMember;
let app: SetupApp;
let revs = 0;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.empty(database);
  pds = await startTestPds();
  member = await pds.newMember();
  app = await startSetupApp(postgres, database, pds, [member]);
  for (const record of [PROFILE, PAGE]) await put(record);
});
afterEach(async () => {
  await sql("DROP TRIGGER IF EXISTS stopped ON app.erased_member");
  await app.close();
  await pds.stop();
});

const sql = (text: string) => postgres.sql(database, text);
const xrpc = (method: string, init?: RequestInit) =>
  loopbackFetch(`${pds.url}/xrpc/${method}`, {
    ...init,
    headers: { authorization: member.bearer, "content-type": "application/json" },
  });
async function put(record: { $type: string }) {
  const body = JSON.stringify({ repo: member.did, collection: record.$type, rkey: "self", record });
  expect((await xrpc("com.atproto.repo.putRecord", { method: "POST", body })).status).toBe(200);
}
/** The record as Tap tells of it. */
async function arrives(record: { $type: string; visibility?: string }) {
  revs += 1;
  const rev = `3n3pfgfshr${["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"][revs % 10]}2d`;
  const write = { action: "update", cid: await recordCid(record), value: record } as const;
  await app.arrives({ id: revs, type: "record", did: member.did, collection: record.$type, rkey: "self", rev, write });
}
const erased = () => sql(`INSERT INTO app.erased_member (did) VALUES ('${member.did}')`);
/** Their records are in the index as well. */
const indexed = async () => {
  for (const record of [PROFILE, PAGE])
    await sql(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
      ('${member.did}', '${record.$type}', 'self', '${await recordCid(record)}', '3n3p222222222', '${JSON.stringify(record)}')`);
};

/** What someone signed out finds of the member. */
async function found() {
  const { status, body } = await app.send(null, "GET", `/users/${member.did}/profile`);
  const page = status !== 200 ? status : body.restricted === true ? "restricted" : "open";
  const people = (await app.send(null, "GET", "/search/people")).body.data as { did: string }[];
  const declared = `repo=${member.did}&collection=sh.unset.graph.declaration&rkey=self`;
  const inboxes = await xrpc(`com.atproto.space.listSpaces?spaceType=sh.unset.space.inbox&spaceDid=${member.did}`);
  return {
    page,
    searched: people.some(({ did }) => did === member.did),
    picture: (await app.send(null, "GET", `/users/${member.did}/avatar`)).status,
    declaration: (await xrpc(`com.atproto.repo.getRecord?${declared}`)).ok,
    inbox: ((await inboxes.json()) as { spaces: unknown[] }).spaces.length === 1,
  };
}

test("signed in and not agreed, they are as absent as before", async () => {
  await indexed();
  await erased();
  expect(await found()).toEqual(ABSENT);
  await app.signIn(member.did);
  expect(await found()).toEqual(ABSENT);
});

test("neither the nightly look at every page nor a change in another app brings them back", async () => {
  await indexed();
  await erased();
  await app.signIn(member.did);
  await app.nightly();
  expect(await found()).toEqual(ABSENT);
  await arrives({ ...PAGE, visibility: "signed-in" });
  await arrives(PAGE);
  await app.nightly();
  expect(await found()).toEqual(ABSENT);
});

test("agreeing brings everything back, once", async () => {
  await indexed();
  await erased();
  await app.signIn(member.did);
  await app.agree(member.did);
  expect(await found()).toEqual(BACK);
  expect(await sql(`SELECT count(*) FROM app.erased_member WHERE did = '${member.did}'`)).toBe("0");
  await app.signIn(member.did);
  await app.nightly();
  expect(await found()).toEqual(BACK);
});

test("an agreement that stops before the deletion is forgotten leaves them absent, and the next try finishes", async () => {
  await indexed();
  await erased();
  await app.signIn(member.did);
  await sql(`CREATE OR REPLACE FUNCTION app.stopped() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'stopped'; END $$`);
  await sql(`CREATE TRIGGER stopped BEFORE DELETE ON app.erased_member FOR EACH ROW EXECUTE FUNCTION app.stopped()`);
  const agreeing = { terms: "2026-12-01", privacy: "2026-12-01" };
  expect((await app.send(member.did, "PUT", "/me/legal", agreeing)).status).not.toBe(204);
  await app.nightly();
  expect(await found()).toEqual(ABSENT);
  await sql("DROP TRIGGER stopped ON app.erased_member");
  await app.agree(member.did);
  expect(await found()).toEqual(BACK);
});

test("signing in while the host of their account does not serve it makes no inbox and keeps what their audiences are owed", async () => {
  await indexed();
  await sql(`INSERT INTO appview.account (did, active, status) VALUES ('${member.did}', false, 'deactivated')`);
  await app.signIn(member.did);
  await app.agree(member.did);
  expect((await found()).inbox).toBe(false);
  const owed = () => sql(`SELECT count(*) FROM app.page_unpublished WHERE did = '${member.did}'`);
  expect(await owed()).toBe("1");
  await sql(`UPDATE appview.account SET active = true, status = 'active'`);
  await app.signIn(member.did);
  expect((await found()).inbox).toBe(true);
  expect(await owed()).toBe("0");
});

test("a member who agreed to earlier terms keeps their page while the new ones wait", async () => {
  await indexed();
  await app.signIn(member.did);
  await app.agree(member.did);
  await sql(`UPDATE auth."user" SET "legalTerms" = '2026-01-01'`);
  await app.signIn(member.did);
  await app.nightly();
  expect(await found()).toEqual(BACK);
});

test("a member from before the terms step keeps their page when they sign in", async () => {
  await indexed();
  await app.signIn(member.did);
  await app.agree(member.did);
  await sql(`UPDATE auth."user" SET "legalTerms" = NULL, "legalPrivacy" = NULL, "legalAcceptedAt" = NULL`);
  await app.signIn(member.did);
  await app.nightly();
  expect(await found()).toEqual(BACK);
});
