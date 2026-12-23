// What a restore keeps of members' choices of who sees them (level-restore-cli.ts), between two real databases: the
// restored one, and the one it replaces. Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { SQL } from "bun";
import { holdLevels } from "./level-restore-cli.ts";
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

test("what a member closed since keeps its older versions hidden, and what they still wait for goes on", async () => {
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
    { did: ASKED, card: "", level: "friends", state: "moving", rev: null },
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
