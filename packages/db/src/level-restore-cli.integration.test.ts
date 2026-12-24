// What a restore keeps of members' choices of who sees them (level-restore-cli.ts), between two real databases: the
// restored one, and the one it replaces. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { holdLevels, INDEX } from "./level-restore-cli.ts";
import { adminConnection, startTestPostgres, type TestPostgres } from "./test-database.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
const [CLOSED, OPEN, UNREAD, GONE, CARD, ASKED] = [did("a"), did("b"), did("c"), did("d"), did("e"), did("f")] as const;
let postgres: TestPostgres;
let restored: { name: string; admin: SQL };
let replaced: { name: string; admin: SQL };
beforeAll(async () => {
  postgres = await startTestPostgres();
  const made = async () => {
    const name = await postgres.migratedDatabase();
    return { name, admin: adminConnection(name) };
  };
  [restored, replaced] = [await made(), await made()];
});
afterAll(async () => {
  await Promise.all([restored?.admin.close(), replaced?.admin.close()]);
  await postgres?.stop();
});
beforeEach(async () => {
  for (const { name, admin } of [restored, replaced]) {
    await postgres.empty(name);
    for (const each of [CLOSED, OPEN, UNREAD, GONE, CARD, ASKED])
      await admin.unsafe(`
        INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('${each}', '${Bun.SHA256.hash(each, "hex")}@did.invalid', false);
        INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
          SELECT name, 'atproto', id, now() FROM auth."user" WHERE name = '${each}';
        INSERT INTO app.profile_level (did, visibility, verified, read_at) VALUES ('${each}', 'public', true, now())`);
  }
});

const held = async () =>
  (await restored.admin`
    SELECT did, card, level, state, rev FROM app.page_narrowing ORDER BY did, card`) as unknown as object[];

test("a page the replaced database knows as closed stays closed until its member chooses again", async () => {
  await replaced.admin.unsafe(`
    UPDATE app.profile_level SET visibility = 'owner-only' WHERE did IN ('${CLOSED}', '${GONE}');
    UPDATE app.profile_level SET verified = false WHERE did = '${UNREAD}';
    INSERT INTO app.erased_member (did) VALUES ('${GONE}')`);
  expect(await holdLevels(restored.admin, replaced.admin)).toEqual({ pages: 2 });
  const whole = { card: "", level: "owner-only", state: "conflict", rev: null };
  expect(await held()).toEqual([
    { did: CLOSED, ...whole },
    { did: UNREAD, ...whole },
  ]);
  // No level of the backup counts before the member's own record was read again: that may be the stricter one.
  expect(
    (await restored.admin`SELECT count(*)::int AS n FROM app.profile_level WHERE verified`) as unknown as object[],
  ).toEqual([{ n: 0 }]);
  expect(await holdLevels(restored.admin, replaced.admin)).toEqual({ pages: 2 });
});

test("what a member closed since keeps its older versions hidden, and the stricter of two holds the page", async () => {
  await replaced.admin.unsafe(`
    INSERT INTO app.page_narrowing (did, card, level, state, rev, due_at) VALUES
      ('${CARD}', 'card', 'only-me', 'finished', '3n3pfgfshrz2d', now()),
      ('${ASKED}', '', 'friends', 'moving', NULL, now());
    UPDATE app.profile_level SET visibility = 'owner-only' WHERE did = '${ASKED}'`);
  await restored.admin.unsafe(`
    INSERT INTO app.page_narrowing (did, card, level, state, due_at) VALUES ('${CARD}', 'card', 'friends', 'moving', now())`);
  await holdLevels(restored.admin, replaced.admin);
  expect(await held()).toEqual([
    { did: CARD, card: "card", level: "only-me", state: "finished", rev: "3n3pfgfshrz2d" },
    { did: ASKED, card: "", level: "owner-only", state: "conflict", rev: null },
  ]);
});

test("a member the newer database never knew keeps the restored level, as on a new server", async () => {
  await replaced.admin.unsafe(`DELETE FROM app.profile_level; DELETE FROM auth."user"`);
  await restored.admin.unsafe(`UPDATE app.profile_level SET visibility = 'signed-in' WHERE did = '${CLOSED}'`);
  expect(await holdLevels(restored.admin, replaced.admin)).toEqual({ pages: 1 });
  expect(await held()).toEqual([{ did: CLOSED, card: "", level: "signed-in", state: "conflict", rev: null }]);
});

test("with no other database, the restored one's own levels hold, as the PDS may be of an earlier moment", async () => {
  await restored.admin.unsafe(`UPDATE app.profile_level SET visibility = 'signed-in' WHERE did = '${CLOSED}'`);
  expect(await holdLevels(restored.admin, restored.admin)).toEqual({ pages: 1 });
  expect(await held()).toEqual([{ did: CLOSED, card: "", level: "signed-in", state: "conflict", rev: null }]);
});

test.each(["moving", "settling", "conflict"])(
  "an unfinished change (%s) of a page gives way to a stricter level and never to a wider one",
  async (state) => {
    for (const [did, asked] of [
      [UNREAD, "signed-in"],
      [CLOSED, "chosen"],
      [OPEN, "followers"],
    ])
      await restored.admin.unsafe(`INSERT INTO app.page_narrowing (did, card, level, state, due_at)
        VALUES ('${did}', '', '${asked}', '${state}', now())`);
    // Unread: held as its owner's alone. Closed: wider than what was asked. Open: public, so only the change holds it.
    await replaced.admin.unsafe(`
      UPDATE app.profile_level SET verified = false WHERE did = '${UNREAD}';
      UPDATE app.profile_level SET visibility = 'signed-in' WHERE did = '${CLOSED}'`);
    await holdLevels(restored.admin, replaced.admin);
    // Each waits for its member to choose: none goes on by itself.
    const whole = { card: "", state: "conflict", rev: null };
    expect(await held()).toEqual([
      { did: CLOSED, ...whole, level: "chosen" },
      { did: OPEN, ...whole, level: "followers" },
      { did: UNREAD, ...whole, level: "owner-only" },
    ]);
  },
);

test("search engines and AI get only pages that are open to them in both, and none when one database is lost", async () => {
  const chosen = async (admin: SQL, rows: [string, boolean, boolean][]) => {
    for (const [did, engines, ai] of rows)
      await admin.unsafe(`INSERT INTO app.discoverability (did, search_engines, ai_search, updated_at)
        VALUES ('${did}', ${engines}, ${ai}, now())`);
  };
  const left = async () =>
    (await restored.admin`SELECT did, search_engines, ai_search FROM app.discoverability ORDER BY did`) as unknown as object[];
  await chosen(restored.admin, [
    [CLOSED, true, true],
    [OPEN, true, true],
    [UNREAD, true, false],
  ]);
  await chosen(replaced.admin, [
    [CLOSED, true, false],
    [UNREAD, false, true],
    [CARD, true, true],
  ]);
  await holdLevels(restored.admin, replaced.admin);
  expect(await left()).toEqual([{ did: CLOSED, search_engines: true, ai_search: false }]);
  await holdLevels(restored.admin, restored.admin);
  expect(await left()).toEqual([]);
});

test("every table of the public index is named as emptied or kept, and one that is not stops the restore", async () => {
  const rows = (await restored.admin`
    SELECT schemaname || '.' || tablename AS name FROM pg_tables WHERE schemaname = 'appview'`) as { name: string }[];
  expect(rows.map(({ name }) => name).filter((name) => !(name in INDEX))).toEqual([]);
  await restored.admin.unsafe("CREATE TABLE appview.other (did text)");
  try {
    await expect(holdLevels(restored.admin, replaced.admin)).rejects.toThrow("appview.other");
  } finally {
    await restored.admin.unsafe("DROP TABLE appview.other");
  }
});

test("the index forgets what it can read again and keeps who was closed or gone", async () => {
  await restored.admin.unsafe(`
    INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES ('${OPEN}', 'sh.unset.actor.page', 'self', 'c', 'r', '{}');
    INSERT INTO appview.account (did, active, status) VALUES ('${OPEN}', true, 'active'), ('${GONE}', false, 'takendown');
    INSERT INTO appview.left_repo (did) VALUES ('${GONE}')`);
  await holdLevels(restored.admin, replaced.admin);
  const dids = async (table: string) =>
    ((await restored.admin.unsafe(`SELECT did FROM ${table}`)) as { did: string }[]).map(({ did }) => did);
  expect(await dids("appview.record")).toEqual([]);
  expect(await dids("appview.account")).toEqual([GONE]);
  expect(await dids("appview.left_repo")).toEqual([GONE]);
});
