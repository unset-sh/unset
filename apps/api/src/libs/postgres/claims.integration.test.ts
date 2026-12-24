// What a pass takes of the rows that are due, against real Postgres, as `backend`: no more than it asked for, also while
// the table's statistics are from when it was almost empty. Postgres then goes over the table first and, where the choice
// of rows is a plain subquery, makes that choice anew for each row, which finds others each time (SKIP LOCKED).
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createJweSealer, parseKeyring, sealContext } from "@unset-sh/seal";
import { createAccountChecks } from "./account-checks.ts";
import { createEvidenceStore } from "./evidence-store.ts";
import { createGroupGrantEnds } from "./group-grant-ends.ts";
import { createPageNarrowings } from "./page-narrowings.ts";
import type { Pool } from "./pool.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";
import { silent } from "./test-log.ts";

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let jwe: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
  jwe = await sealer.sealJson({}, sealContext("app.group_grant_end.jwe", "row"));
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const LIMIT = 5;
const now = new Date();
const ends = () => createGroupGrantEnds({ pool, sealer, log: silent, keep: (grant: object) => grant });
/** The member of row `i`. */
const DID = "'did:plc:' || translate(lpad(i::text, 24, '0'), '0189', 'abcd')";
const ID = "gen_random_uuid()";
/** Due in the order they were stored, as rows mostly are. */
const PAST = "now() - interval '1 hour' + i * interval '1 second'";

test.each([
  {
    what: "accounts to ask about",
    table: "appview.account",
    row: `(did, active, status, check_due_at) SELECT ${DID}, true, 'active', ${PAST}`,
    take: () => createAccountChecks(pool).take(LIMIT),
    taken: "check_due_at > now()",
  },
  {
    what: "matches still to be reported",
    table: "evidence.package",
    row: `(id, sealed, manifest, unreported, report_next_at)
      SELECT ${ID}, 'b1.${"A".repeat(43)}.${"B".repeat(16)}.CCCC', '{}', 'JWE', ${PAST}`,
    take: () => createEvidenceStore(pool).takeUnreported(now, LIMIT),
    taken: "report_tries = 1",
  },
  {
    what: "members who are leaving a community",
    table: "app.group_grant",
    row: `(key, group_did, member_did, sealed, jwe, client_kid, updated_at, leaving_since, leave_check_at)
      SELECT 'did:plc:${"g".repeat(24)} ' || ${DID}, 'did:plc:${"g".repeat(24)}', ${DID}, 's1.k1.x', 'JWE', 'held', now(), ${PAST}, ${PAST}`,
    take: () => ends().takeLeaving(now, LIMIT),
    taken: "leave_check_at > now()",
  },
  {
    what: "community grants to revoke",
    table: "app.group_grant_end",
    row: `(id, jwe, expires_at, next_at) SELECT ${ID}, 'JWE', now() + interval '1 day', ${PAST}`,
    take: () => ends().take(now, LIMIT),
    taken: "attempts = 1",
  },
  {
    what: "unfinished changes to fewer people",
    table: "app.page_narrowing",
    row: `(did, card, level, due_at) SELECT ${DID}, 'card', 'only-me', ${PAST}`,
    take: () => createPageNarrowings(pool).wake(LIMIT),
    taken: "attempts = 1",
  },
  {
    what: "sign-in grants to end",
    table: "app.replaced_grant",
    row: `(id, did, jwe, replaced_at) SELECT ${ID}, ${DID}, 'JWE', ${PAST}`,
    take: () => createReplacedGrantStore({ pool, sealer, log: silent }).due(LIMIT),
    taken: "tried_at IS NOT NULL",
  },
])("of the $what a pass takes $table's next five and no more", async ({ table, row, take, taken }) => {
  const values = row.replace("JWE", jwe);
  const fill = (from: number, to: number) =>
    postgres.sql(database, `INSERT INTO ${table} ${values} FROM generate_series(${from}, ${to}) AS i`);
  await fill(1, 1);
  await postgres.sql(database, `ANALYZE ${table}`);
  await fill(2, 20);
  const count = () => postgres.sql(database, `SELECT count(*) FROM ${table} WHERE ${taken}`);
  await take();
  expect(await count()).toBe("5");
  await take();
  expect(await count()).toBe("10");
});
