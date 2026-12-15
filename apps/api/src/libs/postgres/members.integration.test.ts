// Whether unset.sh knows an account (members.ts), against real Postgres as `backend`: a member, an account with
// indexed records, never one it has not seen or one that deleted its unset.sh account.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createMembers } from "./members.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
let postgres: TestPostgres;
let database: string;
let members: ReturnType<typeof createMembers>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  members = createMembers(await postgres.connectAs(database, "backend", 2));
  await postgres.sql(
    database,
    `INSERT INTO app.chat_account (did, localpart, state) VALUES ('${did("a")}', '${"a".repeat(24)}', 'ready');
     INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
       VALUES ('${did("b")}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}'),
              ('${did("c")}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}');
     INSERT INTO app.erased_member (did) VALUES ('${did("c")}');`,
  );
});
afterAll(() => postgres.stop());

describe("an account unset.sh knows", () => {
  test("is a member or has indexed records, and never one that deleted its unset.sh account", async () => {
    expect(await members.known(did("a"))).toBe(true);
    expect(await members.known(did("b"))).toBe(true);
    expect(await members.known(did("c"))).toBe(false);
    expect(await members.known(did("d"))).toBe(false);
  });
});
