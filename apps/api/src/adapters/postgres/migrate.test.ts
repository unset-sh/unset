// P1.11 (migrate.ts): Drizzle's migrator and our checks around it, against a real Postgres. Each test gets its own
// database owned by migrator and its own migrations folder in Drizzle Kit's layout (`meta/_journal.json` and
// `<tag>.sql`); the run connects as migrator over TCP (test-database.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../shared/log/index.ts";
import { type MigrateOptions, migrate } from "./migrate.ts";
import { MIGRATIONS } from "./migrate-cli.ts";
import { randomPassword, startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;

// Drop each test's database before creating the next. PostgreSQL 18 forces a checkpoint on DROP DATABASE
// (src/backend/commands/dbcommands.c `dropdb`); retaining the suite's databases flushes their dirty pages at teardown.
beforeEach(async () => {
  postgres = await startTestPostgres();
});
afterEach(() => postgres.stop());

/** A fresh database owned by migrator, an empty migrations folder, and the log lines the run writes. */
async function setup(username = "migrator", password = postgres.migratorPassword) {
  const database = await postgres.createDatabase();
  const dir = mkdtempSync(join(tmpdir(), "unset-migrations-"));
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({
    service: "migrate",
    commit: "0".repeat(40),
    env: "test",
    write: (line) => lines.push(JSON.parse(line)),
  });
  const options: MigrateOptions = {
    connection: { hostname: postgres.host, port: postgres.port, database, username, password, tls: false },
    dir,
    root: dir,
    checkQueryFiles: true,
    log,
    retryDelaysMs: [],
  };
  // The journal Drizzle Kit writes: one entry per file, keyed by `when` (drizzle-kit 0.31.11 meta/_journal.json).
  const entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] = [];
  mkdirSync(join(dir, "meta"));
  const save = () =>
    writeFileSync(join(dir, "meta", "_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries }));
  save();
  /** Adds or rewrites `<tag>.sql`; a new tag is journalled at `when` (default: after the last). */
  const write = (tag: string, sql: string, when = (entries.at(-1)?.when ?? 1_700_000_000_000) + 1000) => {
    writeFileSync(join(dir, `${tag}.sql`), sql);
    if (!entries.some((e) => e.tag === tag))
      entries.push({ idx: entries.length, version: "7", when, tag, breakpoints: true });
    save();
  };
  const remove = (tag: string) => {
    rmSync(join(dir, `${tag}.sql`));
    entries.splice(
      entries.findIndex((e) => e.tag === tag),
      1,
    );
    save();
  };
  const query = (sql: string) => postgres.sql(database, sql);
  const events = () => lines.map((line) => line.event);
  return { database, options, write, remove, query, lines, events };
}

const TABLE_A = "-- phase: expand\nCREATE TABLE a (id int PRIMARY KEY);\n";
const TABLE_B = "-- phase: expand\nCREATE TABLE b (id int PRIMARY KEY);\n";
const LEDGER = "drizzle.__drizzle_migrations";

describe("migrate", () => {
  test("applies_in_order", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", "-- phase: expand\nCREATE TABLE b (a int REFERENCES a (id));\n");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: ["0000_a", "0001_b"], ahead: 0 });
    expect(await t.query(`SELECT length(hash) FROM ${LEDGER} ORDER BY created_at`)).toBe("64\n64");
    expect(t.lines.at(-1)).toMatchObject({ event: "migrate.done", count: 2 });
  });

  test("applies_the_repository_migrations", async () => {
    const t = await setup();
    const options = { ...t.options, ...MIGRATIONS };
    const first = await migrate(options);
    expect(first.ok && first.applied[0]).toBe("0000_init");
    expect(await migrate(options)).toEqual({ ok: true, applied: [], ahead: 0 });
  });

  test("idempotent_rerun", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    await migrate(t.options);
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 0 });
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("1");
  });

  test("checksum_mismatch_exit_2", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    await migrate(t.options);
    t.write("0000_a", `${TABLE_A}-- edited\n`);
    t.write("0001_b", TABLE_B);
    expect(await migrate(t.options)).toMatchObject({
      ok: false,
      exit: 2,
      reason: "checksum_mismatch",
      version: 0,
      file: "0000_a.sql",
    });
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("1");
    expect(await t.query("SELECT to_regclass('b') IS NULL")).toBe("t");
  });

  test("out_of_order_exit_3", async () => {
    // Drizzle alone skips a file journalled before the newest applied one (drizzle-orm issue #5769); we refuse it.
    const t = await setup();
    t.write("0000_a", TABLE_A, 1_700_000_002_000);
    await migrate(t.options);
    t.write("0001_b", TABLE_B, 1_700_000_001_000);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 3, reason: "out_of_order", file: "0001_b.sql" });
    expect(await t.query("SELECT to_regclass('b') IS NULL")).toBe("t");
  });

  test("database_ahead_exit_0", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", TABLE_B);
    t.write("0002_c", "-- phase: expand\nCREATE TABLE c (id int);\n");
    await migrate(t.options);
    t.remove("0002_c");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 1 });
    expect(t.lines.at(-1)).toMatchObject({ event: "migrate.database_ahead", count: 1 });
  });

  test("failing_migration_rolls_back", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    await migrate(t.options);
    t.write("0001_b", TABLE_B);
    t.write("0002_c", "-- phase: expand\nCREATE TABLE c (id int);\nSELEC 1;\n");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "sql_error" });
    // Drizzle runs every pending file in one transaction: neither 0001 nor 0002 is applied.
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("1");
    expect(await t.query("SELECT to_regclass('b') IS NULL AND to_regclass('c') IS NULL")).toBe("t");
    // The log carries the SQLSTATE (42601 syntax_error), never the driver's message.
    expect(t.lines.at(-1)).toEqual(
      expect.objectContaining({ event: "migrate.failed", reason: "sql_error", sqlstate: "42601" }),
    );
    expect(JSON.stringify(t.lines)).not.toContain("SELEC");
  });

  test("concurrent_runs", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", "-- phase: expand\nCREATE TABLE b (id int);\nSELECT pg_sleep(0.5);\n");
    const results = await Promise.all([migrate(t.options), migrate(t.options)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.flatMap((r) => (r.ok ? r.applied : [])).sort()).toEqual(["0000_a", "0001_b"]);
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("2");
  });

  test("another_run_holds_the_lock", async () => {
    const t = await setup();
    t.write("0000_slow", "-- phase: expand\nSELECT pg_sleep(2);\n");
    const first = migrate(t.options);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await migrate({ ...t.options, lockWaitMs: 600 })).toMatchObject({ ok: false, reason: "lock_timeout" });
    expect(await first).toMatchObject({ ok: true, applied: ["0000_slow"] });
  });

  test("expand_lint", async () => {
    const t = await setup();
    t.write("0000_a", "-- phase: expand\nCREATE TABLE x (y int, z int);\n");
    t.write("0001_drop", "-- phase: expand\n\nALTER TABLE x DROP COLUMN y;\n");
    expect(await migrate(t.options)).toMatchObject({
      ok: false,
      exit: 1,
      reason: "lint_drop",
      file: "0001_drop.sql",
      line: 3,
    });
    expect(await t.query(`SELECT to_regclass('${LEDGER}') IS NULL`)).toBe("t");
    t.write("0001_drop", "-- phase: contract\n\nALTER TABLE x DROP COLUMN y;\n");
    expect(await migrate(t.options)).toMatchObject({ ok: true, applied: ["0000_a", "0001_drop"] });
    t.write("0002_none", "CREATE TABLE w (id int);\n");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "no_phase_header", line: 1 });
  });

  test("index_needs_query_comment", async () => {
    const t = await setup();
    t.write("0000_a", `${TABLE_A}CREATE INDEX a_idx ON a (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "lint_index_comment", line: 3 });
    t.write("0000_a", `${TABLE_A}-- query: meta/_journal.json\n-- why: speed\nCREATE INDEX a_idx ON a (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: true, applied: ["0000_a"] });
    t.write("0001_b", `${TABLE_B}-- query: missing.ts\n-- why: speed\nCREATE INDEX b_idx ON b (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "lint_index_query_file", line: 5 });
  });

  test("unreadable_folder_exit_1", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.remove("0000_a");
    writeFileSync(join(t.options.dir, "meta", "_journal.json"), "{");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "unreadable_migrations" });
  });

  test("must_be_migrator", async () => {
    const password = randomPassword();
    await postgres.sql("postgres", `DROP ROLE IF EXISTS other; CREATE ROLE other LOGIN PASSWORD '${password}'`);
    const t = await setup("other", password);
    await postgres.sql("postgres", `GRANT CONNECT ON DATABASE ${t.database} TO other`);
    t.write("0000_a", TABLE_A);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "not_migrator" });
    expect(await t.query("SELECT to_regclass('a') IS NULL")).toBe("t");
  });

  test("unreachable_database_exit_1", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    const closed = { ...t.options.connection, port: 1 };
    const started = Date.now();
    const result = await migrate({ ...t.options, connection: closed, retryDelaysMs: [50, 100] });
    expect(result).toMatchObject({ ok: false, exit: 1, reason: "connect_failed" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    // A login the running server refuses is final: no retry. An unknown role, because the test server may trust every
    // password (tooling's check runs Postgres with POSTGRES_HOST_AUTH_METHOD=trust).
    const refused = { ...t.options.connection, username: "no_such_role" };
    expect(await migrate({ ...t.options, connection: refused, retryDelaysMs: [60_000] })).toMatchObject({
      ok: false,
      reason: "connect_failed",
    });
  });
});
