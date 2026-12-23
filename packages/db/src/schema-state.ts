// The check a process makes before it uses the database: every migration this code holds is applied, from the same SQL.
// It also reads whether each login is there, and what it may do that Postgres lets everyone do. It only reads, as the process's own runtime role; packages/db's command is what applies migrations.
import type { Connection } from "@unset-sh/server-kit";
import type { SQL } from "bun";
import { LARGE_OBJECT_FUNCTIONS, LOCK_FUNCTIONS, LOCK_RIGHTS, SPARE_DATABASES } from "./public-rights.ts";
import { compareLedger, connect, loadMigrations, type Migration, readLedger } from "./migrate.ts";
import { sqlstateOf } from "./db.ts";
import { migrationsDir } from "./migrations-dir.ts";
import { ROSTER } from "./roles.ts";

/** A login and what it may do, or may not: a function as Postgres names it, or `connect(<database>)`. */
type LoginRight = { readonly role: string; readonly right: string };
/** How many there are, and the first of them, so that a person knows where to look. */
type CountedRights = LoginRight & { readonly count: number };

export type SchemaState =
  /** `ahead` counts applied migrations this code does not have: an older release after a rollback. */
  | {
      readonly ok: true;
      readonly ahead: number;
      /** Rights to take an advisory lock, use a large object or enter a spare database that a login has and does not need: the superuser's step did not run here. */
      readonly openRights?: CountedRights;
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
        /** A login that is not optional (roles.ts) is not there, or may not log in or connect to this database. */
        | "login_missing"
        /** A login may not take an advisory lock its work needs. */
        | "locks_refused"
        | "behind";
      /** The migrations not applied, without a file, or applied from other SQL; the logins that are not there; the rights a login lacks. */
      readonly count?: number;
      /** The first login at fault, and the right it lacks. */
      readonly role?: string;
      readonly right?: string;
      readonly sqlstate?: string;
    };

/**
 * Which logins cannot come in, being gone, without LOGIN or kept out of this database, and which rights the others lack,
 * or have beyond public-rights.ts, a way into a spare database included.
 */
async function loginRights(client: SQL): Promise<{ absent: string[]; missing: LoginRight[]; open: LoginRight[] }> {
  const logins = Object.keys(LOCK_RIGHTS);
  const usable = await client<{ name: string }[]>`
    SELECT rolname AS name FROM pg_catalog.pg_roles
     WHERE rolname IN ${client(logins)} AND rolcanlogin
       AND pg_catalog.has_database_privilege(oid, current_database(), 'CONNECT')`;
  const expected = logins.filter((login) => ROSTER.find(({ name }) => name === login)?.optional !== true);
  const rows = await client<(LoginRight & { may: boolean })[]>`
    SELECT r.rolname AS role, f.call AS right, pg_catalog.has_function_privilege(r.oid, f.call, 'EXECUTE') AS may
      FROM pg_catalog.pg_roles r, unnest(${client.array([...LOCK_FUNCTIONS, ...LARGE_OBJECT_FUNCTIONS], "text")}) AS f (call)
     WHERE r.rolname IN ${client(logins)}
     ORDER BY r.rolname, f.call`;
  const spare = await client<LoginRight[]>`
    SELECT r.rolname AS role, 'connect(' || d.datname || ')' AS right
      FROM pg_catalog.pg_roles r, pg_catalog.pg_database d
     WHERE r.rolname IN ${client(logins)} AND d.datname IN ${client([...SPARE_DATABASES])}
       AND d.datname <> current_database() AND pg_catalog.has_database_privilege(r.oid, d.oid, 'CONNECT')
     ORDER BY r.rolname, d.datname`;
  const needs = ({ role, right }: LoginRight) => LOCK_RIGHTS[role]?.includes(right) === true;
  return {
    absent: expected.filter((login) => !usable.some(({ name }) => name === login)),
    missing: rows.filter((row) => needs(row) && !row.may),
    open: [...rows.filter((row) => !needs(row) && row.may), ...spare],
  };
}
const counted = (rights: readonly LoginRight[], { role, right }: LoginRight): CountedRights => ({
  count: rights.length,
  role,
  right,
});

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
    const { absent, missing, open } = await loginRights(client);
    if (absent[0] !== undefined) return { ok: false, reason: "login_missing", count: absent.length, role: absent[0] };
    if (missing[0] !== undefined) return { ok: false, reason: "locks_refused", ...counted(missing, missing[0]) };
    return {
      ok: true,
      ahead: verdict.ahead,
      ...(open[0] === undefined ? {} : { openRights: counted(open, open[0]) }),
    };
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    return { ok: false, reason: "ledger_unreadable", ...(sqlstate === undefined ? {} : { sqlstate }) };
  } finally {
    await client.close();
  }
}
