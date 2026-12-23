// The check a process makes before it uses the database: every migration this code holds is applied, from the same SQL.
// It also reads who may take which advisory lock. It only reads, as the process's own runtime role; packages/db's command is what applies migrations.
import type { Connection } from "@unset-sh/server-kit";
import type { SQL } from "bun";
import { LOCK_FUNCTIONS, LOCK_RIGHTS, SPARE_DATABASES } from "./advisory-locks.ts";
import { compareLedger, connect, loadMigrations, type Migration, readLedger } from "./migrate.ts";
import { sqlstateOf } from "./db.ts";
import { migrationsDir } from "./migrations-dir.ts";

export type SchemaState =
  /** `ahead` counts applied migrations this code does not have: an older release after a rollback. */
  | {
      readonly ok: true;
      readonly ahead: number;
      /** Rights to take an advisory lock, or to enter a database with them all, that a login has and does not need: the superuser's step did not run here. */
      readonly openLocks?: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "unreadable_migrations"
        | "connect_failed"
        | "ledger_unreadable"
        | "checksum_mismatch"
        /** An applied migration from before the newest one has no file here. */
        | "applied_file_missing"
        | "mixed_history"
        /** A migration from before the newest applied one never ran; the command refuses it as well. */
        | "out_of_order"
        /** A login may not take an advisory lock its work needs. */
        | "locks_refused"
        | "behind";
      /** The migrations not applied, without a file, or applied from other SQL; the rights a login lacks. */
      readonly count?: number;
      readonly sqlstate?: string;
    };

/** How many rights to take an advisory lock the logins lack, and how many they have beyond LOCK_RIGHTS, a way into a spare database included. */
async function lockRights(client: SQL): Promise<{ missing: number; open: number }> {
  const rows = await client<{ login: string; lock: string; may: boolean }[]>`
    SELECT r.rolname AS login, l.lock, pg_catalog.has_function_privilege(r.oid, l.lock, 'EXECUTE') AS may
      FROM pg_catalog.pg_roles r, unnest(${client.array([...LOCK_FUNCTIONS], "text")}) AS l (lock)
     WHERE r.rolname IN ${client(Object.keys(LOCK_RIGHTS))}`;
  const spare = await client<{ role: string }[]>`
    SELECT r.rolname AS role FROM pg_catalog.pg_roles r, pg_catalog.pg_database d
     WHERE r.rolname IN ${client(Object.keys(LOCK_RIGHTS))} AND d.datname IN ${client([...SPARE_DATABASES])}
       AND d.datname <> current_database() AND pg_catalog.has_database_privilege(r.oid, d.oid, 'CONNECT')`;
  const needs = (row: { login: string; lock: string }) => LOCK_RIGHTS[row.login]?.includes(row.lock) === true;
  return {
    missing: rows.filter((row) => needs(row) && !row.may).length,
    open: rows.filter((row) => !needs(row) && row.may).length + spare.length,
  };
}

const REASONS = {
  edited: "checksum_mismatch",
  gone: "applied_file_missing",
  mixed: "mixed_history",
  late: "out_of_order",
  behind: "behind",
} as const;

export async function schemaState(options: {
  readonly connection: Connection;
  readonly dir?: string;
  /** Waits between connection attempts while Postgres starts (migrate.ts connect). */
  readonly retryDelaysMs?: readonly number[];
}): Promise<SchemaState> {
  let migrations: Migration[];
  try {
    migrations = loadMigrations(options.dir ?? migrationsDir);
  } catch {
    return { ok: false, reason: "unreadable_migrations" };
  }
  const client = await connect(options.connection, "schema-check", options.retryDelaysMs);
  if (client === null) return { ok: false, reason: "connect_failed" };
  try {
    const verdict = compareLedger(migrations, await readLedger(client));
    if (verdict.kind !== "current")
      return {
        ok: false,
        reason: REASONS[verdict.kind],
        count: (verdict.kind === "gone" ? verdict.names : verdict.migrations).length,
      };
    const { missing, open } = await lockRights(client);
    if (missing > 0) return { ok: false, reason: "locks_refused", count: missing };
    return { ok: true, ahead: verdict.ahead, ...(open === 0 ? {} : { openLocks: open }) };
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    return { ok: false, reason: "ledger_unreadable", ...(sqlstate === undefined ? {} : { sqlstate }) };
  } finally {
    await client.close();
  }
}
