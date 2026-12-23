// The level each member's page gets as 20261222090629_permission_facts runs on a database that already has members.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createMigrateLogger } from "./migrate-log.ts";
import { MIGRATIONS } from "./migrate.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

/** Padded with a digit no name ends in, so the name can be read back. */
const didOf = (name: string) => `did:plc:${name.padEnd(24, "2")}`;
const MIGRATION = "20261222090629_permission_facts";
let postgres: TestPostgres;
let before: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  before = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS.dir, before, {
    recursive: true,
    // This migration and whatever came after it.
    filter: (path) => !/^\d{14}_/.test(basename(path)) || basename(path) < MIGRATION,
  });
});
afterAll(async () => {
  rmSync(before, { recursive: true, force: true });
  await postgres?.stop();
});

test("members from before keep the level their indexed page says, an unknown one is closed, none is taken as confirmed, and the rest get none", async () => {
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

  const page = (level?: unknown) =>
    JSON.stringify({ cards: [], ...(level === undefined ? {} : { visibility: level }) });
  const PAGES: Record<string, string | null> = {
    public: page("public"),
    signedin: page("signed-in"),
    followers: page("followers"),
    onlyme: page("only-me"),
    unnamed: page(),
    unknown: page("everyone"),
    odd: page(7),
    nothing: page(null),
    nopage: null,
    erased: page("public"),
    outsider: page("public"),
  };
  for (const [name, value] of Object.entries(PAGES)) {
    const did = didOf(name);
    if (name !== "outsider")
      await postgres.sql(
        database,
        `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${createHash("sha256").update(did).digest("hex")}@did.invalid', false) RETURNING id)
         INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${did}', 'atproto', id, now() FROM u`,
      );
    if (value !== null)
      await postgres.sql(
        database,
        `INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES
          ('${did}', 'sh.unset.actor.page', 'self', 'bafy', '3n3pfgfshrz2d', '${value}'),
          ('${did}', 'sh.unset.actor.page', 'other', 'bafy', '3n3pfgfshrz2d', '{"visibility":"public"}')`,
      );
  }
  await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${didOf("erased")}')`);

  expect(await run(MIGRATIONS.dir)).toMatchObject({ ok: true });
  expect(
    (
      await postgres.sql(
        database,
        `SELECT rtrim(replace(did, 'did:plc:', ''), '2'), visibility, verified FROM app.profile_level`,
      )
    )
      .split("\n")
      .toSorted(),
  ).toEqual([
    "followers|owner-only|f",
    "nothing|owner-only|f",
    "odd|owner-only|f",
    "onlyme|owner-only|f",
    "public|public|f",
    "signedin|signed-in|f",
    "unknown|owner-only|f",
    "unnamed|public|f",
  ]);
});
