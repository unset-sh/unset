// Drizzle's migrator and our checks around it, against a real Postgres. Each test gets its own
// database owned by migrator and its own v1 migration folders; the run connects as migrator over TCP.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, type MigrateOptions, type MigrateResult, migrate } from "./migrate.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { schemaState } from "./schema-state.ts";
import { adminConnection, randomPassword, startTestPostgres, type TestPostgres } from "./test-database.ts";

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
  const log = createMigrateLogger({
    service: "migrate",
    commit: "0".repeat(40),
    env: "test",
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  const options: MigrateOptions = {
    connection: { hostname: postgres.host, port: postgres.port, database, username, password, tls: false },
    dir,
    root: dir,
    checkQueryFiles: true,
    log,
    retryDelaysMs: [],
  };
  const entries: { when: number; tag: string; name: string }[] = [];
  const save = () =>
    writeFileSync(
      join(dir, "legacy-journal.json"),
      JSON.stringify({ entries: entries.map(({ when, name }) => ({ when, name })) }),
    );
  save();
  const name = (tag: string) => {
    const entry = entries.find((e) => e.tag === tag);
    if (!entry) throw new Error(`Missing test migration ${tag}`);
    return entry.name;
  };
  /** Original millis remain in the finite compatibility map; new folder names retain the original ordinal. */
  const write = (tag: string, sql: string, when = (entries.at(-1)?.when ?? 1_700_000_000_000) + 1000) => {
    if (!entries.some((e) => e.tag === tag))
      entries.push({ when, tag, name: `${new Date(when).toISOString().replace(/\D/g, "").slice(0, 14)}_${tag}` });
    mkdirSync(join(dir, name(tag)), { recursive: true });
    writeFileSync(join(dir, name(tag), "migration.sql"), sql);
    save();
  };
  const remove = (tag: string) => {
    rmSync(join(dir, name(tag)), { recursive: true });
    entries.splice(
      entries.findIndex((e) => e.tag === tag),
      1,
    );
    save();
  };
  const query = (sql: string) => postgres.sql(database, sql);
  const events = () => lines.map((line) => line.event);
  return { database, options, write, remove, name, query, lines, events };
}

const TABLE_A = "-- phase: expand\nCREATE TABLE a (id int PRIMARY KEY);\n";
const TABLE_B = "-- phase: expand\nCREATE TABLE b (id int PRIMARY KEY);\n";
const LEDGER = "drizzle.__drizzle_migrations";

/** The actual v0 ledger shape, with deliberately non-sequential IDs and original millisecond timestamps. */
async function seedLegacy(
  t: Awaited<ReturnType<typeof setup>>,
  files: { tag: string; sql: string; when: number; id: number }[],
) {
  for (const f of files) t.write(f.tag, f.sql, f.when);
  await t.query(`CREATE SCHEMA drizzle AUTHORIZATION migrator;
    SET ROLE migrator;
    CREATE TABLE ${LEDGER} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
    ${files.map((f) => `${f.sql}\nINSERT INTO ${LEDGER} (id, hash, created_at) VALUES (${f.id}, '${createHash("sha256").update(f.sql).digest("hex")}', ${f.when});`).join("\n")}`);
}

describe("migrate", () => {
  test("applies_in_order", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", "-- phase: expand\nCREATE TABLE b (a int REFERENCES a (id));\n");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [t.name("0000_a"), t.name("0001_b")], ahead: 0 });
    expect(await t.query(`SELECT length(hash) FROM ${LEDGER} ORDER BY created_at`)).toBe("64\n64");
    expect(t.lines.at(-1)).toMatchObject({ event: "migrate.done", count: 2 });
  });

  test("applies_the_repository_migrations", async () => {
    const t = await setup();
    const options = { ...t.options, ...MIGRATIONS };
    const first = await postgres.migrate(options);
    expect(first.ok && first.applied[0]).toBe("20261125225305_0000_init");
    expect(await postgres.migrate(options)).toEqual({ ok: true, applied: [], ahead: 0 });
  });

  test("idempotent_rerun", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    await migrate(t.options);
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 0 });
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("1");
  });

  test("upgrades_same_second_legacy_history_without_reapplying_sql_or_changing_ids", async () => {
    const t = await setup();
    await seedLegacy(t, [
      { tag: "0000_a", sql: TABLE_A, when: 1_700_000_000_123, id: 41 },
      { tag: "0001_b", sql: TABLE_B, when: 1_700_000_000_456, id: 73 },
    ]);
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 0 });
    expect(await t.query(`SELECT id, created_at, name, applied_at IS NULL FROM ${LEDGER} ORDER BY id`)).toBe(
      `41|1700000000123|${t.name("0000_a")}|t\n73|1700000000456|${t.name("0001_b")}|t`,
    );
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 0 });
    t.write("0002_c", "-- phase: expand\nCREATE TABLE c (id int);\n");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [t.name("0002_c")], ahead: 0 });
  });

  test("checks_legacy_hashes_before_upgrading_the_ledger", async () => {
    const t = await setup();
    await seedLegacy(t, [{ tag: "0000_a", sql: TABLE_A, when: 1_700_000_000_123, id: 41 }]);
    t.write("0000_a", `${TABLE_A}-- edited\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 2, reason: "checksum_mismatch" });
    expect(
      await t.query(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema='drizzle' AND column_name='name'",
      ),
    ).toBe("0");
  });

  test("legacy_database_requires_its_original_identity_map", async () => {
    const t = await setup();
    await seedLegacy(t, [{ tag: "0000_a", sql: TABLE_A, when: 1_700_000_000_123, id: 41 }]);
    rmSync(join(t.options.dir, "legacy-journal.json"));
    expect(await migrate(t.options)).toMatchObject({ ok: false, reason: "legacy_history_unavailable" });
    expect(
      await t.query(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema='drizzle' AND column_name='name'",
      ),
    ).toBe("0");
  });

  test("legacy_database_ahead_does_not_upgrade_or_apply", async () => {
    const t = await setup();
    await seedLegacy(t, [
      { tag: "0000_a", sql: TABLE_A, when: 1_700_000_000_123, id: 41 },
      { tag: "0001_b", sql: TABLE_B, when: 1_700_000_000_456, id: 73 },
    ]);
    t.remove("0001_b");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [], ahead: 1 });
    expect(
      await t.query(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema='drizzle' AND column_name='name'",
      ),
    ).toBe("0");
  });

  test("failed_pending_sql_also_rolls_back_the_legacy_ledger_upgrade", async () => {
    const t = await setup();
    await seedLegacy(t, [{ tag: "0000_a", sql: TABLE_A, when: 1_700_000_000_123, id: 41 }]);
    t.write("0001_b", `${TABLE_B}SELEC 1;\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, reason: "sql_error" });
    expect(await t.query("SELECT to_regclass('b') IS NULL")).toBe("t");
    expect(
      await t.query(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema='drizzle' AND column_name='name'",
      ),
    ).toBe("0");
    expect(await t.query(`SELECT id, created_at FROM ${LEDGER}`)).toBe("41|1700000000123");
  });

  test("incomplete_v1_migration_is_not_silently_ignored", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    rmSync(join(t.options.dir, t.name("0000_a"), "migration.sql"));
    expect(await migrate(t.options)).toMatchObject({ ok: false, reason: "unreadable_migrations" });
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
      file: `${t.name("0000_a")}/migration.sql`,
    });
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("1");
    expect(await t.query("SELECT to_regclass('b') IS NULL")).toBe("t");
  });

  test("out_of_order_exit_3", async () => {
    // v1 can apply an older missing folder; the project still refuses it before a newer applied migration.
    const t = await setup();
    t.write("0000_a", TABLE_A, 1_700_000_002_000);
    await migrate(t.options);
    t.write("0001_b", TABLE_B, 1_700_000_001_000);
    expect(await migrate(t.options)).toMatchObject({
      ok: false,
      exit: 3,
      reason: "out_of_order",
      file: `${t.name("0001_b")}/migration.sql`,
    });
    expect(await t.query("SELECT to_regclass('b') IS NULL")).toBe("t");
    // The start check names it too: `behind` would send the reader to the command that has just refused.
    const { connection, dir } = t.options;
    expect(await schemaState({ connection, dir, retryDelaysMs: [] })).toEqual({
      ok: false,
      reason: "out_of_order",
      count: 1,
    });
  });

  test("a recorded migration whose file is gone stops the run and the start check, also with others to apply", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", TABLE_B);
    t.write("0002_c", "-- phase: expand\nCREATE TABLE c (id int);\n");
    await migrate(t.options);
    const gone = t.name("0001_b");
    t.remove("0001_b");
    const file = `${gone}/migration.sql`;
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 3, reason: "applied_file_missing", file });
    const { connection, dir } = t.options;
    const state = () => schemaState({ connection, dir, retryDelaysMs: [] });
    expect(await state()).toEqual({ ok: false, reason: "applied_file_missing", count: 1 });
    t.write("0003_d", "-- phase: expand\nCREATE TABLE d (id int);\n");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 3, reason: "applied_file_missing", file });
    expect(await state()).toEqual({ ok: false, reason: "applied_file_missing", count: 1 });
    expect(await t.query("SELECT to_regclass('d') IS NULL")).toBe("t");
  });

  test("a recorded migration of the old ledger whose file is gone stops the run", async () => {
    const t = await setup();
    await seedLegacy(t, [
      { tag: "0000_a", sql: TABLE_A, when: 1_700_000_001_000, id: 1 },
      { tag: "0001_b", sql: TABLE_B, when: 1_700_000_002_000, id: 2 },
    ]);
    t.remove("0000_a");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 3, reason: "applied_file_missing" });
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

  test("a database ahead of this code but missing one of its migrations is refused", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", TABLE_B);
    t.write("0002_c", "-- phase: expand\nCREATE TABLE c (id int);\n");
    await migrate(t.options);
    await t.query(`UPDATE ${LEDGER} SET name = '20990101000000_d' WHERE name = '${t.name("0001_b")}'`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 3, reason: "mixed_history" });
    const connection = t.options.connection;
    expect(await schemaState({ connection, dir: t.options.dir, retryDelaysMs: [] })).toEqual({
      ok: false,
      reason: "mixed_history",
      count: 1,
    });
  });

  test("a folder with no migrations is refused", async () => {
    const t = await setup();
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "unreadable_migrations" });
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
      expect.objectContaining({ event: "migrate.failed", reason: "sql_error", sqlstate: "42601" }) as Record<
        string,
        unknown
      >,
    );
    expect(JSON.stringify(t.lines)).not.toContain("SELEC");
  });

  test("concurrent_runs", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.write("0001_b", "-- phase: expand\nCREATE TABLE b (id int);\nSELECT pg_sleep(0.5);\n");
    const results = await Promise.all([migrate(t.options), migrate(t.options)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.flatMap((r) => (r.ok ? r.applied : [])).sort()).toEqual([t.name("0000_a"), t.name("0001_b")]);
    expect(await t.query(`SELECT count(*) FROM ${LEDGER}`)).toBe("2");
  });

  test("a run cut off midway leaves nothing behind, and the next run applies everything", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    await migrate(t.options);
    t.write("0001_b", TABLE_B);
    t.write("0002_wait", "-- phase: expand\nSELECT pg_advisory_xact_lock(42);\nCREATE TABLE c (id int);\n");
    const gate = adminConnection(t.database);
    try {
      await gate`SELECT pg_advisory_lock(42)`;
      const cutOff = migrate(t.options);
      // The run has created `b` and waits inside the third file when its session is ended.
      const ended = () =>
        gate<{ pg_terminate_backend: boolean }[]>`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
             WHERE datname = ${t.database} AND application_name = 'migrate' AND wait_event_type = 'Lock'`;
      let early: MigrateResult | undefined;
      void cutOff.then((result) => {
        early = result;
      });
      const deadline = Date.now() + 10_000;
      while ((await ended()).length === 0) {
        if (early !== undefined) throw new Error(`the run ended before it waited: ${JSON.stringify(early)}`);
        if (Date.now() > deadline) throw new Error("the run did not reach the third file within 10 s");
        await Bun.sleep(10);
      }
      expect(await cutOff).toMatchObject({ ok: false, exit: 1 });
    } finally {
      await gate.close();
    }
    const state = `SELECT to_regclass('b') IS NULL, to_regclass('c') IS NULL, count(*) FROM ${LEDGER}`;
    expect(await t.query(state)).toBe("t|t|1");
    expect(await migrate(t.options)).toEqual({ ok: true, applied: [t.name("0001_b"), t.name("0002_wait")], ahead: 0 });
    expect(await t.query(state)).toBe("f|f|3");
  }, 20_000);

  test("another_run_holds_the_lock", async () => {
    const t = await setup();
    t.write("0000_slow", "-- phase: expand\nSELECT pg_sleep(2);\n");
    const first = migrate(t.options);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await migrate({ ...t.options, lockWaitMs: 600 })).toMatchObject({ ok: false, reason: "lock_timeout" });
    expect(await first).toMatchObject({ ok: true, applied: [t.name("0000_slow")] });
  });

  test("expand_lint", async () => {
    const t = await setup();
    t.write("0000_a", "-- phase: expand\nCREATE TABLE x (y int, z int);\n");
    t.write("0001_drop", "-- phase: expand\n\nALTER TABLE x DROP COLUMN y;\n");
    expect(await migrate(t.options)).toMatchObject({
      ok: false,
      exit: 1,
      reason: "lint_drop",
      file: `${t.name("0001_drop")}/migration.sql`,
      line: 3,
    });
    expect(await t.query(`SELECT to_regclass('${LEDGER}') IS NULL`)).toBe("t");
    t.write("0001_drop", "-- phase: contract\n\nALTER TABLE x DROP COLUMN y;\n");
    expect(await migrate(t.options)).toMatchObject({ ok: true, applied: [t.name("0000_a"), t.name("0001_drop")] });
    t.write("0002_none", "CREATE TABLE w (id int);\n");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "no_phase_header", line: 1 });
  });

  test("index_needs_query_comment", async () => {
    const t = await setup();
    t.write("0000_a", `${TABLE_A}CREATE INDEX a_idx ON a (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "lint_index_comment", line: 3 });
    t.write("0000_a", `${TABLE_A}-- query: legacy-journal.json\n-- why: speed\nCREATE INDEX a_idx ON a (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: true, applied: [t.name("0000_a")] });
    t.write("0001_b", `${TABLE_B}-- query: missing.ts\n-- why: speed\nCREATE INDEX b_idx ON b (id);\n`);
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "lint_index_query_file", line: 5 });
  });

  test("unreadable_folder_exit_1", async () => {
    const t = await setup();
    t.write("0000_a", TABLE_A);
    t.remove("0000_a");
    writeFileSync(join(t.options.dir, "legacy-journal.json"), "{");
    expect(await migrate(t.options)).toMatchObject({ ok: false, exit: 1, reason: "unreadable_migrations" });
  });

  test("must_be_migrator", async () => {
    const [other = ""] = await postgres.rolesOfItsOwn(["other"]);
    const password = randomPassword();
    await postgres.sql("postgres", `ALTER ROLE ${other} PASSWORD '${password}'`);
    const t = await setup(other, password);
    await postgres.sql("postgres", `GRANT CONNECT ON DATABASE ${t.database} TO ${other}`);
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
