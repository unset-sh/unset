// What the check after a restore says of the present keys (seal-check-cli.ts), against real Postgres as `backend`, on what
// a restore leaves (packages/db access-restore-cli.ts). Fails, never skips, without Postgres.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { endAccess } from "@unset-sh/db/access-restore";
import { adminConnection } from "@unset-sh/db/test-database";
import { createJweSealer, type Keyring, parseKeyring } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import { createGroupGrantEnds } from "./group-grant-ends.ts";
import { createOAuthSessionStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { rewrapSealedColumns } from "./rewrap-cli.ts";
import { countClosed } from "./seal-check-cli.ts";
import { sealedContext } from "./sealed-columns.ts";
import { signedInAs, signUp } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

type Saved = { authMethod: { method: "none" }; n: number };
const DID = `did:plc:${"r".repeat(24)}` as Did;
const GROUP = `did:plc:${"g".repeat(24)}`;
const GRANT: Saved = { authMethod: { method: "none" }, n: 1 };
let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
});
beforeEach(() => postgres.empty(database));
afterAll(() => postgres.stop());

const admin = (text: string) => postgres.sql(database, text);
const ring = (fill: number) =>
  parseKeyring(JSON.stringify({ active: "k", keys: { k: Buffer.alloc(32, fill).toString("base64") } })) as Keyring;
const [THEIRS, OTHER] = [ring(1), ring(2)];
const sealer = createJweSealer(THEIRS.namedByKey());
function recorder() {
  const lines: { event: LogEvent; fields: LogFields }[] = [];
  const record = (event: LogEvent, fields: LogFields = {}) => {
    lines.push({ event, fields });
  };
  const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
  return { lines, log };
}
const silent = recorder().log;

/** A member with a grant, a grant on a community and an unreported match, as a backup holds them, and then restored. */
async function restored() {
  await signUp(admin, DID);
  const sessions = createOAuthSessionStore<Saved>({ pool, sealer, log: silent });
  await sessions.setOver(DID, undefined, GRANT, await signedInAs(admin, DID));
  const community = await sealer.sealJson({ n: 2 }, sealedContext("app.group_grant.jwe", `${GROUP} ${DID}`));
  await admin(`INSERT INTO app.group_grant (key, member_did, group_did, sealed, jwe, client_kid, updated_at)
    VALUES ('${GROUP} ${DID}', '${DID}', '${GROUP}', 's1.k1.x', '${community}', 'k1', now())`);
  const id = crypto.randomUUID();
  const owed = await sealer.seal(new TextEncoder().encode(DID), sealedContext("evidence.package.unreported", id));
  await admin(`INSERT INTO evidence.package (id, sealed, manifest, unreported)
    VALUES ('${id}', 'b1.${"A".repeat(43)}.${"A".repeat(16)}.AAAA', '{}', '${owed}')`);
  const client = adminConnection(database);
  await endAccess(client).finally(() => client.close());
}

test("with the keys of the backup everything opens, and what a restore ended can be ended at its server", async () => {
  await restored();
  expect(await countClosed({ pool, keyring: THEIRS, log: silent })).toBe(0);
  const [grant] = await createReplacedGrantStore<Saved>({ pool, sealer, log: silent }).of(DID);
  expect(await grant?.open()).toEqual(GRANT);
  const ends = createGroupGrantEnds<{ n: number }, { n: number }>({ pool, sealer, log: silent, keep: (each) => each });
  expect(await ends.take(new Date(), 5)).toMatchObject([{ value: { n: 2 } }]);
});

test("what was moved as it was sealed goes along to a new key, and then opens without the old one", async () => {
  await restored();
  const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");
  const both = parseKeyring(JSON.stringify({ active: "n", keys: { n: key(2), k: key(1) } })) as Keyring;
  expect(await rewrapSealedColumns({ pool, keyring: both, log: silent })).toBe(0);
  const fresh = parseKeyring(JSON.stringify({ active: "n", keys: { n: key(2) } })) as Keyring;
  expect(await countClosed({ pool, keyring: fresh, log: silent })).toBe(0);
});

test("with other keys it says how many values of which column stay closed, and never whose", async () => {
  await restored();
  const { lines, log } = recorder();
  expect(await countClosed({ pool, keyring: OTHER, log })).toBe(3);
  const closed = lines.filter(({ event }) => event === "seal.check_closed").map(({ fields }) => fields);
  expect(closed.map(({ column, count }) => `${String(column)} ${String(count)}`).toSorted()).toEqual([
    "app.group_grant_end.jwe 1",
    "app.replaced_grant.stored_jwe 1",
    "evidence.package.unreported 1",
  ]);
  expect(JSON.stringify(lines)).not.toContain(DID);
});
