// The whole command against a real Postgres: migrations and role passwords are one locked piece of work.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, migrate } from "./migrate.ts";
import { runCommand } from "./migrate-cli.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { ROSTER, syncRolePasswords } from "./roles.ts";
import { adminConnection, type RuntimeRole, startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
const passwordsDir = mkdtempSync(join(tmpdir(), "unset-command-"));
beforeAll(async () => {
  postgres = await startTestPostgres();
  // Those every test run gives the roles, so the files beside this one can go on signing in.
  for (const { name, passwordFrom } of ROSTER)
    writeFileSync(join(passwordsDir, passwordFrom), postgres.passwordOf(name as RuntimeRole));
});
afterAll(async () => {
  await postgres.stop();
  rmSync(passwordsDir, { recursive: true, force: true });
});

/** The command on `database` as `migrator`, silent. */
const optionsFor = (database: string) => ({
  connection: {
    hostname: postgres.host,
    port: postgres.port,
    database,
    username: "migrator",
    password: postgres.migratorPassword,
    tls: false as const,
  },
  ...MIGRATIONS,
  log: createMigrateLogger({ service: "migrate", commit: "0".repeat(40), env: "test", write: () => undefined }),
  retryDelaysMs: [],
});

test("a run gives the database's own rights to the processes alone, also with no migration left to apply", async () => {
  const database = await postgres.migratedDatabase();
  const rights = () => postgres.sql("postgres", `SELECT datacl FROM pg_database WHERE datname = '${database}'`);
  const migrated = await rights();
  // As in a database a backup was loaded into: every login may enter, and the processes only as everyone does.
  const logins = ROSTER.map(({ name }) => name).join(", ");
  await postgres.sql(
    database,
    `GRANT CONNECT, TEMPORARY ON DATABASE ${database} TO PUBLIC; REVOKE ALL ON DATABASE ${database} FROM ${logins}`,
  );
  expect(await rights()).not.toBe(migrated);
  await postgres.changingRoles(async () => {
    expect(await runCommand({ ...optionsFor(database), passwordsDir })).toBe(0);
  });
  const sorted = (acl: string) => acl.replace(/[{}]/g, "").split(",").toSorted();
  expect(sorted(await rights())).toEqual(sorted(migrated));
}, 20_000);

test("a run whose session ends stops there: it sets no password and does not call itself done", async () => {
  const database = await postgres.migratedDatabase();
  const admin = adminConnection(database);
  // Another password for the first login, which only a run without its lock would set.
  const other = mkdtempSync(join(tmpdir(), "unset-command-other-"));
  for (const { passwordFrom } of ROSTER) writeFileSync(join(other, passwordFrom), "another-password-of-32-characters");
  const stored = () => postgres.sql(database, "SELECT string_agg(rolpassword, ',' ORDER BY rolname) FROM pg_authid");
  try {
    await postgres.changingRoles(async () => {
      const before = await stored();
      let sync: unknown;
      const result = await migrate({
        ...optionsFor(database),
        beforeUnlock: async (session) => {
          await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                       WHERE datname = ${database} AND application_name = 'migrate'`;
          await Bun.sleep(100);
          sync = await syncRolePasswords({ session, secretsDir: other });
        },
      });
      expect(sync).toMatchObject({ ok: false, reason: "database" });
      expect(result).toMatchObject({ ok: false, exit: 1, reason: "connection_lost" });
      expect(await stored()).toBe(before);
    });
  } finally {
    await admin.close();
    rmSync(other, { recursive: true, force: true });
  }
}, 20_000);

test("another run cannot start while this one is still setting the role passwords", async () => {
  const database = await postgres.migratedDatabase();
  const options = optionsFor(database);
  const admin = adminConnection(database);
  try {
    await postgres.changingRoles(async () => {
      let first: Promise<number> | undefined;
      await admin.begin(async (tx) => {
        // The first run waits for this lock on the first role inside its password step.
        await tx.unsafe(`COMMENT ON ROLE ${ROSTER[0]?.name} IS NULL`);
        first = runCommand({ ...options, passwordsDir });
        let exit: number | undefined;
        void first.then((code) => {
          exit = code;
        });
        const waiting = () =>
          tx<{ waiting: boolean }[]>`SELECT true AS waiting FROM pg_stat_activity
             WHERE datname = ${database} AND wait_event_type = 'Lock' AND query LIKE 'COMMENT ON ROLE%'`;
        const deadline = Date.now() + 10_000;
        while ((await waiting()).length === 0) {
          if (exit !== undefined) throw new Error(`the first run ended early with exit ${exit}`);
          if (Date.now() > deadline) throw new Error("the first run did not reach its password step within 10 s");
          await tx`SELECT pg_stat_clear_snapshot()`;
          await Bun.sleep(10);
        }
        expect(await migrate({ ...options, lockWaitMs: 300 })).toMatchObject({ ok: false, reason: "lock_timeout" });
      });
      expect(await first).toBe(0);
    });
  } finally {
    await admin.close();
  }
}, 20_000);
