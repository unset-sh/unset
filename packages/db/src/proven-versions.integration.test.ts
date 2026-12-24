// What 20261224084000_proven_versions makes of the records and finished changes of a database that already has members.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createMigrateLogger } from "./migrate-log.ts";
import { MIGRATIONS } from "./migrate.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const MIGRATION = "20261224084000_proven_versions";
const didOf = (name: string) => `did:plc:${name.padEnd(24, "2")}`;
const [CLOSED_AT, LATER] = ["3n3pfgfshrz2d", "3n3pfgfshrz2f"];
let postgres: TestPostgres;
let before: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  before = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS.dir, before, {
    recursive: true,
    filter: (path) => !/^\d{14}_/.test(basename(path)) || basename(path) < MIGRATION,
  });
});
afterAll(async () => {
  rmSync(before, { recursive: true, force: true });
  await postgres?.stop();
});

test("no record counts as seen written, and what was closed once and is there again stays closed and is looked at", async () => {
  const database = await postgres.createDatabase();
  const log = createMigrateLogger({ service: "migrate", commit: "0".repeat(40), env: "test", write: () => undefined });
  const connection = {
    hostname: postgres.host,
    port: postgres.port,
    database,
    username: "migrator",
    password: postgres.migratorPassword,
    tls: false as const,
  };
  const run = (dir: string) => postgres.migrate({ connection, ...MIGRATIONS, dir, log, retryDelaysMs: [] });
  expect(await run(before)).toMatchObject({ ok: true });

  /** Whose page was closed at CLOSED_AT, and what the index has of it. A later public one may be there for any reason. */
  const PAGES = [
    { name: "restamped", rev: LATER, page: { visibility: "public" } },
    { name: "unnamed", rev: LATER, page: {} },
    { name: "stricter", rev: LATER, page: { visibility: "only-me" } },
    { name: "old", rev: CLOSED_AT, page: { visibility: "public" }, looked: false },
    { name: "waits", rev: LATER, page: { visibility: "public" }, unconfirmed: true },
    { name: "moving", rev: LATER, page: { visibility: "public" }, state: "moving", looked: false },
  ];
  for (const { name, rev, page, unconfirmed = false, state = "finished" } of PAGES)
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed) VALUES
         ('${didOf(name)}', 'sh.unset.actor.page', 'self', 'bafy', '${rev}', '${JSON.stringify(page)}', ${unconfirmed}),
         ('${didOf(name)}', 'sh.unset.card', 'closed', 'bafycard', '${CLOSED_AT}', '{}', false);
       INSERT INTO app.page_narrowing (did, card, level, state, rev, due_at) VALUES
         ('${didOf(name)}', '', 'only-me', '${state}', '${CLOSED_AT}', now()),
         ('${didOf(name)}', 'closed', 'only-me', 'finished', '${CLOSED_AT}', now())`,
    );

  // Of this one only a card is there again, and a look at the page was put off.
  await postgres.sql(
    database,
    `UPDATE appview.record SET rev = '${LATER}' WHERE did = '${didOf("old")}' AND rkey = 'closed';
     DELETE FROM appview.page_change;
     INSERT INTO appview.page_change (did, due_at) VALUES ('${didOf("old")}', now() + interval '6 hours')`,
  );

  expect(await run(MIGRATIONS.dir)).toMatchObject({ ok: true });
  const read = async (query: string) => (await postgres.sql(database, query)).split("\n").filter(Boolean).toSorted();
  expect(await read("SELECT DISTINCT level || ' ' || coalesce(source_cid, '-') FROM app.page_narrowing")).toEqual([
    "only-me -",
  ]);
  // The page job looks at whatever is there again, and asks (apps/api shared/documents/put-back.ts).
  expect(await read("SELECT did FROM appview.page_change WHERE due_at <= now()")).toEqual(
    PAGES.flatMap(({ name, looked = true }) => (looked || name === "old" ? [didOf(name)] : [])).toSorted(),
  );
  expect(await read("SELECT DISTINCT seen_live::text FROM appview.record")).toEqual(["false"]);
  expect(await read("SELECT did FROM appview.record WHERE since_rev IS DISTINCT FROM rev")).toEqual([didOf("waits")]);
});
