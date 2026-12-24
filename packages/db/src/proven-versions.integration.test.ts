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

test("no record counts as seen written, and a page that was closed once stays at the level it is shown at", async () => {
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

  /** Whose page was closed at CLOSED_AT, what the index has of it, and what its level is after. */
  const PAGES = [
    { name: "reopened", rev: LATER, page: { visibility: "public" }, level: "public" },
    { name: "unnamed", rev: LATER, page: {}, level: "public" },
    { name: "friends", rev: LATER, page: { visibility: "friends" }, level: "friends" },
    { name: "chosen", rev: LATER, page: { visibility: "chosen" }, level: "chosen" },
    // A level nobody knows is read as the owner's alone, as by the API (shared/documents/visibility.ts).
    { name: "nullish", rev: LATER, page: { visibility: null }, level: "owner-only" },
    { name: "strange", rev: LATER, page: { visibility: "everyone" }, level: "owner-only" },
    { name: "number", rev: LATER, page: { visibility: 5 }, level: "owner-only" },
    // From before it was closed: it is not shown, and stays so.
    { name: "old", rev: CLOSED_AT, page: { visibility: "public" }, level: "only-me" },
    { name: "waits", rev: LATER, page: { visibility: "public" }, unconfirmed: true, level: "only-me" },
    { name: "moving", rev: LATER, page: { visibility: "public" }, state: "moving", level: "only-me" },
  ];
  for (const { name, rev, page, unconfirmed = false, state = "finished" } of PAGES)
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed) VALUES
         ('${didOf(name)}', 'sh.unset.actor.page', 'self', 'bafy', '${rev}', '${JSON.stringify(page)}', ${unconfirmed}),
         ('${didOf(name)}', 'sh.unset.card', 'closed', 'bafycard', '${LATER}', '{}', false);
       INSERT INTO app.page_narrowing (did, card, level, state, rev, due_at) VALUES
         ('${didOf(name)}', '', 'only-me', '${state}', '${CLOSED_AT}', now()),
         ('${didOf(name)}', 'closed', 'only-me', 'finished', '${CLOSED_AT}', now())`,
    );

  expect(await run(MIGRATIONS.dir)).toMatchObject({ ok: true });
  const read = async (query: string) => (await postgres.sql(database, query)).split("\n").filter(Boolean).toSorted();
  expect(await read("SELECT did || ' ' || level FROM app.page_narrowing WHERE card = ''")).toEqual(
    PAGES.map(({ name, level }) => `${didOf(name)} ${level}`).toSorted(),
  );
  // A card that was closed keeps its level and its lack of proof, whatever revision a comparison gave it since.
  expect(
    await read("SELECT DISTINCT level || ' ' || coalesce(source_cid, '-') FROM app.page_narrowing WHERE card <> ''"),
  ).toEqual(["only-me -"]);
  expect(await read("SELECT DISTINCT seen_live::text FROM appview.record")).toEqual(["false"]);
  expect(await read("SELECT did FROM appview.record WHERE since_rev IS DISTINCT FROM rev")).toEqual([didOf("waits")]);
});
