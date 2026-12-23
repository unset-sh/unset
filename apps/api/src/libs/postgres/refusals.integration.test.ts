// What an operator learns of a statement Postgres refused, on real Postgres: its code and the constraint, whichever way
// it was sent and whoever passed over the failure, and never the key or row its error quotes. On K3s the database's own
// log leaves refused statements out (deploy/services/postgres/kubernetes.yaml), so this line is the only trace.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { compile, createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { createLogger } from "../../shared/log/index.ts";
import { createPool, type Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const MARKER = "did:plc:markermarkermarkermarker";
const lines: string[] = [];
const log = createLogger({ service: "http", commit: "a".repeat(40), env: "test", write: (line) => lines.push(line) });
let postgres: TestPostgres;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  await postgres.sql(
    database,
    `CREATE TABLE app.late (did text CONSTRAINT late_did UNIQUE DEFERRABLE INITIALLY DEFERRED);
     GRANT SELECT, INSERT ON app.late TO backend; INSERT INTO app.late VALUES ('${MARKER}');
     INSERT INTO app.erased_member (did) VALUES ('${MARKER}')`,
  );
  const connection = await postgres.connectionAs(database, "backend");
  pool = createPool({ connection, service: "test", max: 2, connectTimeoutS: 5, log });
}, 60_000);
afterAll(async () => {
  await pool?.close();
  await postgres?.stop();
});
beforeEach(() => {
  lines.length = 0;
});

const again = sql`INSERT INTO app.erased_member (did) VALUES (${MARKER})`;
const key = { sqlstate: "23505", constraint: "erased_member_pkey" };
const WAYS: readonly [string, () => PromiseLike<unknown>, object][] = [
  ["a tagged statement", () => pool`INSERT INTO app.erased_member (did) VALUES (${MARKER})`, key],
  ["Drizzle", () => createDb(pool).execute(again), key],
  ["a cancellable statement", () => compile(pool, createDb(pool).execute(again)), key],
  ["a transaction", () => pool.begin((tx) => tx`INSERT INTO app.erased_member (did) VALUES (${MARKER})`), key],
  ["Drizzle's transaction", () => createDb(pool).transaction((tx) => tx.execute(again)), key],
  ["a savepoint", () => createDb(pool).transaction((tx) => tx.transaction((inner) => inner.execute(again))), key],
  [
    "a COMMIT",
    () => pool.begin((tx) => tx`INSERT INTO app.late (did) VALUES (${MARKER})`),
    { sqlstate: "23505", constraint: "late_did" },
  ],
  [
    "a check on the row",
    () => pool`INSERT INTO app.profile_level (did, visibility, verified) VALUES (${MARKER}, 'nonsense', true)`,
    { sqlstate: "23514", constraint: "profile_level_visibility" },
  ],
  ["a value it cannot read", () => pool`SELECT ${MARKER}::text::integer`, { sqlstate: "22P02" }],
];

test.each(WAYS)("%s that is refused leaves one line, without the value", async (_way, send, refusal) => {
  // As the callers do that answer "unavailable" and pass over the failure.
  const failed = await Promise.resolve(send()).then(
    () => false,
    () => true,
  );
  expect(failed).toBe(true);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] as string)).toMatchObject({ level: "warn", event: "database.refused", ...refusal });
  expect(lines.join("")).not.toContain("marker");
});

test("a statement that works leaves none, and answers as before", async () => {
  const rows: Iterable<unknown> = await pool`SELECT 1 AS one`;
  expect([...rows]).toEqual([{ one: 1 }]);
  const values = (await pool`SELECT 1 AS one`.values()) as Iterable<unknown>;
  expect([...values]).toEqual([[1]]);
  const inside: Iterable<unknown> = await pool.begin((tx) => tx`SELECT 2 AS two`);
  expect([...inside]).toEqual([{ two: 2 }]);
  expect(lines).toEqual([]);
});
