// The check a process makes before it uses the database: which migrations are applied, read as its own runtime role
// from a real Postgres. Every answer but "all of them" refuses.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrationsDir } from "./migrations-dir.ts";
import { schemaState } from "./schema-state.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
beforeAll(async () => {
  postgres = await startTestPostgres();
});
// Each dropped database costs a checkpoint, which on a slow disk adds up to more than the default 5 seconds.
afterAll(() => postgres.stop(), 60_000);

const LEDGER = "drizzle.__drizzle_migrations";
const state = async (database: string, role: "backend" | "indexer" = "backend", dir?: string) =>
  schemaState({
    connection: await postgres.connectionAs(database, role),
    retryDelaysMs: [],
    ...(dir === undefined ? {} : { dir }),
  });

describe("schema state", () => {
  test.each(["backend", "indexer"] as const)("%s sees a fully migrated database as current", async (role) => {
    expect(await state(await postgres.migratedDatabase(), role)).toEqual({ ok: true, ahead: 0 });
  });

  test.each([
    [
      "everyone",
      "GRANT EXECUTE ON FUNCTION pg_advisory_lock(bigint) TO PUBLIC",
      { count: 6, role: "backend", right: "pg_advisory_lock(bigint)" },
    ],
    [
      "a login that needs none",
      "GRANT EXECUTE ON FUNCTION pg_advisory_xact_lock(bigint) TO door",
      { count: 1, role: "door", right: "pg_advisory_xact_lock(bigint)" },
    ],
    [
      "everyone, or store a large object,",
      "GRANT EXECUTE ON FUNCTION lo_from_bytea(oid, bytea) TO PUBLIC",
      { count: 6, role: "backend", right: "lo_from_bytea(oid, bytea)" },
    ],
  ])("a database where %s may take a lock is current, and says so", async (_who, grant, openRights) => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(database, grant);
    expect(await state(database)).toEqual({ ok: true, ahead: 0, openRights });
  });

  test("a login that may enter one of the server's own databases counts as open", async () => {
    const database = await postgres.migratedDatabase();
    await state(database); // Sets the login's password, which waits for the same turn as below.
    await postgres.changingRoles(async () => {
      await postgres.sql(database, "GRANT CONNECT ON DATABASE template1 TO door");
      try {
        expect(await state(database)).toEqual({
          ok: true,
          ahead: 0,
          openRights: { count: 1, role: "door", right: "connect(template1)" },
        });
      } finally {
        await postgres.sql(database, "REVOKE CONNECT ON DATABASE template1 FROM door");
      }
    });
  });

  test("a server without a login a process needs is refused, and one without an optional login is not", async () => {
    const database = await postgres.migratedDatabase();
    await state(database);
    // The logins belong to the whole server, so another name stands for a missing one, for as long as this looks.
    const without = async (login: string) =>
      postgres.changingRoles(async () => {
        await postgres.sql(database, `ALTER ROLE ${login} RENAME TO ${login}_away`);
        try {
          return await state(database);
        } finally {
          await postgres.sql(database, `ALTER ROLE ${login}_away RENAME TO ${login}`);
        }
      });
    expect(await without("door")).toEqual({ ok: false, reason: "login_missing", count: 1, role: "door" });
    expect(await without("plugin_operator")).toEqual({ ok: true, ahead: 0 });
  });

  test.each([
    ["log in", "ALTER ROLE door NOLOGIN", "ALTER ROLE door LOGIN"],
    ["connect to this database", "REVOKE CONNECT ON DATABASE % FROM door", "GRANT CONNECT ON DATABASE % TO door"],
  ])("a login that is there but may not %s counts as missing", async (_what, change, back) => {
    const database = await postgres.migratedDatabase();
    await state(database);
    await postgres.changingRoles(async () => {
      await postgres.sql(database, change.replace("%", database));
      try {
        expect(await state(database)).toEqual({ ok: false, reason: "login_missing", count: 1, role: "door" });
      } finally {
        await postgres.sql(database, back.replace("%", database));
      }
    });
  });

  test("a database where a login may not take a lock it needs is refused", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(
      database,
      "REVOKE EXECUTE ON FUNCTION pg_advisory_xact_lock(integer, integer) FROM backend, backend_auth CASCADE",
    );
    await postgres.sql(
      database,
      "SET ROLE migrator; REVOKE EXECUTE ON FUNCTION pg_advisory_xact_lock(integer, integer) FROM backend, backend_auth",
    );
    expect(await state(database)).toEqual({
      ok: false,
      reason: "locks_refused",
      count: 2,
      role: "backend",
      right: "pg_advisory_xact_lock(integer, integer)",
    });
  });

  test("a database missing the newest migration is behind", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(database, `DELETE FROM ${LEDGER} WHERE name = (SELECT max(name) FROM ${LEDGER})`);
    expect(await state(database)).toEqual({ ok: false, reason: "behind", count: 1 });
  });

  test("a database whose ledger the role cannot read is refused", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(database, `REVOKE SELECT ON ${LEDGER} FROM backend`);
    expect(await state(database)).toEqual({ ok: false, reason: "ledger_unreadable", sqlstate: "42501" });
  });

  test("a database that was never migrated is refused", async () => {
    await postgres.migratedDatabase(); // The roles are cluster-global; the empty database needs them to exist.
    const database = await postgres.createDatabase();
    await postgres.sql(database, `GRANT CONNECT ON DATABASE ${database} TO backend`);
    expect(await state(database)).toMatchObject({ ok: false, reason: "ledger_unreadable" });
  });

  test("a migration applied from other SQL is refused", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(
      database,
      `UPDATE ${LEDGER} SET hash = repeat('0', 64) WHERE name = (SELECT max(name) FROM ${LEDGER})`,
    );
    expect(await state(database)).toEqual({ ok: false, reason: "checksum_mismatch", count: 1 });
  });

  test("a database ahead of this code is current, so an older release starts after a rollback", async () => {
    const database = await postgres.migratedDatabase();
    const older = mkdtempSync(join(tmpdir(), "unset-older-release-"));
    try {
      cpSync(migrationsDir, older, { recursive: true });
      const newest = readdirSync(older)
        .filter((name) => /^\d{14}_/.test(name))
        .sort()
        .at(-1);
      rmSync(join(older, newest ?? ""), { recursive: true });
      expect(await state(database, "backend", older)).toEqual({ ok: true, ahead: 1 });
    } finally {
      rmSync(older, { recursive: true, force: true });
    }
  });

  test("a database holding an unknown migration but lacking a known one is refused", async () => {
    const database = await postgres.migratedDatabase();
    await postgres.sql(
      database,
      `UPDATE ${LEDGER} SET name = '20990101000000_elsewhere' WHERE name = (SELECT max(name) FROM ${LEDGER})`,
    );
    expect(await state(database)).toEqual({ ok: false, reason: "mixed_history", count: 1 });
  });

  test("a release folder with no migrations is refused", async () => {
    const empty = mkdtempSync(join(tmpdir(), "unset-empty-release-"));
    try {
      expect(await state(await postgres.migratedDatabase(), "backend", empty)).toEqual({
        ok: false,
        reason: "unreadable_migrations",
      });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("migrations this process cannot read are refused before connecting", async () => {
    const broken = mkdtempSync(join(tmpdir(), "unset-broken-release-"));
    try {
      writeFileSync(join(broken, "legacy-journal.json"), "{");
      expect(await state(await postgres.migratedDatabase(), "backend", broken)).toEqual({
        ok: false,
        reason: "unreadable_migrations",
      });
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });

  test("a Postgres that does not answer is refused, not assumed current", async () => {
    const connection = { ...(await postgres.connectionAs(await postgres.migratedDatabase(), "backend")), port: 1 };
    expect(await schemaState({ connection, retryDelaysMs: [10] })).toEqual({ ok: false, reason: "connect_failed" });
  });
});
