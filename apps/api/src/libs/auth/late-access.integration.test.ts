// What gives access to an account, written while its member's deletion starts, against real Postgres as Better Auth's own
// role: a row that lands first goes with the deletion, one that comes after is refused. The last test compares the
// tables here with every one of Better Auth's that names a user, so a new one cannot be left out.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { LockNamespace } from "../postgres/lock.ts";
import type { Pool } from "../postgres/pool.ts";
import { signUp } from "../postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { deletionStartsFirst } from "../postgres/test-locks.ts";

let postgres: TestPostgres;
let database: string;
let auth: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  auth = await postgres.connectAs(database, "backend_auth");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const admin = (text: string) => postgres.sql(database, text);
const DID = `did:plc:${"a".repeat(24)}` as Did;
const OTHER = `did:plc:${"b".repeat(24)}` as Did;

/** A row in each table, as Better Auth writes it for the user $1. */
const WRITES: Readonly<Record<string, string>> = {
  session: `INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
    SELECT now() + interval '1 day', gen_random_uuid()::text, now(), $1::uuid, "accountId"
      FROM auth.account WHERE "userId" = $1::uuid`,
  passkey: `INSERT INTO auth.passkey ("publicKey", "userId", "credentialID", counter, "deviceType", "backedUp")
    VALUES ('k', $1::uuid, gen_random_uuid()::text, 0, 'singleDevice', false)`,
  twoFactor: `INSERT INTO auth."twoFactor" (secret, "backupCodes", "userId") VALUES ('s', 'c', $1::uuid)`,
  oauthConsent: `INSERT INTO auth."oauthConsent" ("clientId", "userId", scopes) VALUES ('agent', $1::uuid, '{}')`,
  oauthRefreshToken: `INSERT INTO auth."oauthRefreshToken" (token, "clientId", "userId", scopes)
    VALUES (gen_random_uuid()::text, 'agent', $1::uuid, '{}')`,
  oauthAccessToken: `INSERT INTO auth."oauthAccessToken" (token, "clientId", "userId", scopes)
    VALUES (gen_random_uuid()::text, 'agent', $1::uuid, '{}')`,
};

/** Of these, what the end of the user deletes, not the start of the deletion: they open nothing without a session. */
const WITH_THE_USER = ["passkey", "twoFactor"];

describe.each(Object.entries(WRITES))("%s", (name, insert) => {
  const table = `auth."${name}"`;
  const rowsOf = (did: Did) =>
    admin(
      `SELECT count(*) FROM ${table} t JOIN auth.account a ON a."userId" = t."userId" WHERE a."accountId" = '${did}'`,
    );
  /** A member with the grant their sessions hang on, and the write for them. */
  async function memberOf(did: Did) {
    const user = await signUp(admin, did);
    await admin(`
      INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())
        ON CONFLICT DO NOTHING;
      INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('agent', '{}') ON CONFLICT DO NOTHING`);
    return async (on: Pick<Pool, "unsafe"> = auth) => {
      const [written] = (await on.unsafe(`WITH added AS (${insert} RETURNING 1) SELECT count(*)::int AS n FROM added`, [
        user,
      ])) as { n: number }[];
      return written?.n;
    };
  }
  const refused = (write: Promise<unknown>) =>
    write.then(
      () => false,
      () => true,
    );

  test("is written for a member, and for one whose abandoned sign-up is queued", async () => {
    const write = await memberOf(DID);
    await admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${DID}', now(), 'abandoned')`);
    expect(await write()).toBe(1);
  });

  test("on its way as the member's deletion starts, is refused", async () => {
    const write = await memberOf(DID);
    expect(await deletionStartsFirst(admin, { did: DID, table }, () => refused(write()))).toBe(true);
    expect(await rowsOf(DID)).toBe("0");
  });

  test.if(!WITH_THE_USER.includes(name))("written but not committed as the deletion starts, goes with it", async () => {
    const write = await memberOf(DID);
    const start = `
      BEGIN;
      SELECT pg_advisory_xact_lock(${LockNamespace.memberRows}, hashtext('${DID}'));
      INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${DID}', now(), 'deletion');
      COMMIT`;
    let [starting, done] = [Promise.resolve(""), false];
    await auth.begin(async (tx) => {
      expect(await write(tx)).toBe(1);
      starting = admin(start).finally(() => (done = true));
      const waiting = `SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      while (!done && (await admin(waiting)) === "0") await Bun.sleep(5);
    });
    await starting;
    expect(await rowsOf(DID)).toBe("0");
  });

  test("is refused while the deletion is on record, and written for anyone else", async () => {
    const [write, others] = [await memberOf(DID), await memberOf(OTHER)];
    await admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${DID}', now(), 'deletion')`);
    expect([await refused(write()), await others()]).toEqual([true, 1]);
  });
});

test("every table of Better Auth's that names a user is one of these, or gives no access by itself", async () => {
  const found = await admin(`SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'auth' AND column_name = 'userId' ORDER BY 1`);
  const otherwise: Record<string, string> = {
    account: "written by a sign-in, whose lock keeps the deletion away; it opens nothing without a session",
    oauthClient: "an agent's own registration, which reads nothing without a consent",
  };
  expect(found.split("\n").toSorted()).toEqual([...Object.keys(WRITES), ...Object.keys(otherwise)].toSorted());
});
