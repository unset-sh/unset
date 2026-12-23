// The whole command against a real Postgres: migrations and role passwords are one locked piece of work.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, migrate } from "./migrate.ts";
import { runCommand } from "./migrate-cli.ts";
import { createMigrateLogger } from "./migrate-log.ts";
import { ROSTER } from "./roles.ts";
import { adminConnection, randomPassword, startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
const passwordsDir = mkdtempSync(join(tmpdir(), "unset-command-"));
beforeAll(async () => {
  postgres = await startTestPostgres();
  for (const role of ROSTER) writeFileSync(join(passwordsDir, role.passwordFrom), randomPassword());
});
afterAll(async () => {
  await postgres.stop();
  rmSync(passwordsDir, { recursive: true, force: true });
});

test("another run cannot start while this one is still setting the role passwords", async () => {
  const database = await postgres.migratedDatabase();
  const log = createMigrateLogger({ service: "migrate", commit: "0".repeat(40), env: "test", write: () => undefined });
  const connection = {
    hostname: postgres.host,
    port: postgres.port,
    database,
    username: "migrator",
    password: postgres.migratorPassword,
    tls: false as const,
  };
  const options = { connection, ...MIGRATIONS, log, retryDelaysMs: [] };
  const admin = adminConnection(database);
  let first: Promise<number> | undefined;
  try {
    await admin.begin(async (tx) => {
      // ALTER ROLE waits for this lock, which holds the first run inside its password step.
      await tx`LOCK TABLE pg_catalog.pg_authid IN SHARE MODE`;
      first = runCommand({ ...options, passwordsDir });
      let exit: number | undefined;
      void first.then((code) => {
        exit = code;
      });
      const waiting = () =>
        tx<{ waiting: boolean }[]>`SELECT true AS waiting FROM pg_stat_activity
           WHERE datname = ${database} AND wait_event_type = 'Lock' AND query LIKE 'ALTER ROLE%'`;
      const deadline = Date.now() + 10_000;
      while ((await waiting()).length === 0) {
        if (exit !== undefined) throw new Error(`the first run ended early with exit ${exit}`);
        if (Date.now() > deadline) throw new Error("the first run did not reach its password step within 10 s");
        await tx`SELECT pg_stat_clear_snapshot()`;
        await Bun.sleep(10);
      }
      expect(await migrate({ ...options, lockWaitMs: 300 })).toMatchObject({ ok: false, reason: "lock_timeout" });
    });
  } finally {
    await admin.close();
  }
  expect(await first).toBe(0);
}, 20_000);
