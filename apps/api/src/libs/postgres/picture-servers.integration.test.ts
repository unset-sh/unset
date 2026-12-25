// Whose server may be asked for a picture (picture-servers.ts), against real Postgres as `backend`: a member's, by an
// indexed profile or a sign-in here, never one that is erased, being erased or not served by its host, whatever a table
// still holds of it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createPictureServers } from "./picture-servers.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const INDEXED = did("a");
const UNCONFIRMED = did("b");
const SIGNED_IN = did("c");
const PAGE_ONLY = did("d");
const STRANGER = did("e");
const PROFILE = "sh.unset.actor.profile";
let postgres: TestPostgres;
let database: string;
let servers: ReturnType<typeof createPictureServers>;
/** Whether Tap listens to the server an account is on now; those it was asked of. */
let covered: () => Promise<boolean>;
let located: Did[];

const record = (owner: Did, collection: string, unconfirmed = false) =>
  `INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed)
     VALUES ('${owner}', '${collection}', 'self', 'bafy', '3n3pfgfshrz2d', '{}', ${unconfirmed});`;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  servers = createPictureServers(await postgres.connectAs(database, "backend", 2), (who) => {
    located.push(who);
    return covered();
  });
  await postgres.sql(
    database,
    `${record(INDEXED, PROFILE)} ${record(UNCONFIRMED, PROFILE, true)} ${record(PAGE_ONLY, "sh.unset.actor.page")}
     WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
       VALUES ('', repeat('a', 64) || '@did.invalid', false) RETURNING id)
     INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
       SELECT '${SIGNED_IN}', 'atproto', id, now() FROM u`,
  );
});
beforeEach(() => {
  covered = async () => true;
  located = [];
});
afterAll(() => postgres.stop());

test("a member's may be, by their profile in the index, confirmed or not, or by a sign-in here alone", async () => {
  expect(await servers.mayAsk(INDEXED)).toBe("once_active");
  expect(await servers.mayAsk(UNCONFIRMED)).toBe("once_active");
  expect(await servers.mayAsk(SIGNED_IN)).toBe("once_active");
});

test("whether its host serves the account is asked first, until the index has heard of it", async () => {
  await postgres.sql(
    database,
    `INSERT INTO appview.account (did, active, status) VALUES ('${INDEXED}', true, 'active'), ('${STRANGER}', true, 'active')`,
  );
  expect(await servers.mayAsk(INDEXED)).toBe("yes");
  expect(await servers.mayAsk(STRANGER)).toBe("unknown");
  await postgres.sql(database, `DELETE FROM appview.account WHERE did IN ('${INDEXED}', '${STRANGER}')`);
});

test("what the index heard counts only while it hears of the account: elsewhere its host is asked first", async () => {
  await postgres.sql(
    database,
    `INSERT INTO appview.account (did, active, status) VALUES ('${INDEXED}', true, 'active'), ('${SIGNED_IN}', true, 'active')`,
  );
  try {
    for (const who of [INDEXED, SIGNED_IN]) {
      covered = async () => true;
      expect(await servers.mayAsk(who)).toBe("yes");
      covered = async () => false;
      expect(await servers.mayAsk(who)).toBe("once_active");
      covered = () => Promise.reject(new Error("the directory is away"));
      await expect(servers.mayAsk(who)).rejects.toThrow("the directory is away");
    }
  } finally {
    await postgres.sql(database, `DELETE FROM appview.account WHERE did IN ('${INDEXED}', '${SIGNED_IN}')`);
  }
});

test("one of an account that is no member's may not, also when another of its records is indexed", async () => {
  expect(await servers.mayAsk(STRANGER)).toBe("unknown");
  expect(await servers.mayAsk(PAGE_ONLY)).toBe("unknown");
});

test.each([
  ["erased", "app.erased_member", "never", (who: Did) => `(did) VALUES ('${who}')`],
  ["being erased", "app.erasure_pending", "never", (who: Did) => `(next_at, did) VALUES (now(), '${who}')`],
  [
    "not served by its host",
    "appview.account",
    "owner_only",
    (who: Did) => `(did, active, status) VALUES ('${who}', false, 'suspended')`,
  ],
] as const)(
  "one of an account that is %s may not be for others, though its rows are left over",
  async (_what, table, may, row) => {
    for (const who of [INDEXED, SIGNED_IN, STRANGER]) {
      await postgres.sql(database, `INSERT INTO ${table} ${row(who)}`);
      covered = async () => false;
      expect(await servers.mayAsk(who)).toBe(may);
      expect(located).toEqual([]);
      await postgres.sql(database, `DELETE FROM ${table} WHERE did = '${who}'`);
    }
    expect(await servers.mayAsk(SIGNED_IN)).toBe("once_active");
  },
);
