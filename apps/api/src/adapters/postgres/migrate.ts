// The migration run (P1.11; plan §5.2), on Drizzle's own migrator (Alex, 2026-11-25: Drizzle for everything that
// talks to the database). Drizzle Kit writes the files and `meta/_journal.json` (drizzle.config.ts), and drizzle-orm
// 0.45.4's `migrate()` applies every pending one in one transaction and records it in drizzle.__drizzle_migrations
// (node_modules/drizzle-orm/pg-core/dialect.js `migrate`). That migrator takes no lock, never compares the hash it
// stores, and skips a pending file older than the newest applied one (drizzle-orm issues #874, #6706, #5769), so this
// wrapper adds those three checks around it: a session advisory lock on the one connection, an edited-file refusal
// against `readMigrationFiles`' hashes, and a "database ahead" rule for rollback deploys. It also keeps the expand /
// contract lint (sql-lint.ts) on every file before anything runs.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate as drizzleMigrate } from "drizzle-orm/bun-sql/migrator";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import type { Logger } from "../../shared/log/index.ts";
import type { Connection } from "./config.ts";
import { type LintProblem, lintMigration, type Phase, type QueryFiles } from "./sql-lint.ts";

/** The advisory lock key every run takes: "unse" in ASCII. */
export const MIGRATE_LOCK_ID = 0x756e7365;

export type MigrateOptions = {
  readonly connection: Connection;
  /** The migrations folder Drizzle Kit writes (drizzle.config.ts `out`). */
  readonly dir: string;
  /** The repository root, against which an index's `-- query:` file is checked. */
  readonly root: string;
  /** False only in the migrate image, which holds no `-- query:` file (sqlLint's QueryFiles). */
  readonly checkQueryFiles: boolean;
  readonly log: Logger;
  /** How long to wait for another run's lock. Default 60 s. */
  readonly lockWaitMs?: number;
  /** Waits between connection attempts while Postgres starts. Default 1, 2, 4, 8, 16 s (31 s in all). */
  readonly retryDelaysMs?: readonly number[];
};

/** Exit 1 error, 2 an applied file was edited, 3 a pending file is older than one already applied. */
export type MigrateFailure = {
  readonly ok: false;
  readonly exit: 1 | 2 | 3;
  readonly reason: string;
  /** The file's number, the four digits Drizzle Kit puts before its name. */
  readonly version?: number | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly sqlstate?: string | undefined;
};
/** `applied` names journal tags, such as `0003_types`; `ahead` counts applied files this code does not have. */
export type MigrateResult = { readonly ok: true; readonly applied: string[]; readonly ahead: number } | MigrateFailure;

type Migration = MigrationMeta & { readonly tag: string };

/** Drizzle's ledger (drizzle-orm 0.45.4 pg-core/dialect.js: schema `drizzle`, table `__drizzle_migrations`). */
const LEDGER = "drizzle.__drizzle_migrations";
const PHASE_LINE = /^-- phase: (expand|contract)\s*$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const LOCK_POLL_MS = 250;

/** The number and file of a migration, for a failure. */
const at = (m: Migration | undefined): Partial<MigrateFailure> =>
  m === undefined ? {} : { version: Number.parseInt(m.tag, 10), file: `${m.tag}.sql` };

const failure = (exit: 1 | 2 | 3, reason: string, extra: Partial<MigrateFailure> = {}): MigrateFailure => ({
  ok: false,
  exit,
  reason,
  ...extra,
});

/** Reads the files through Drizzle and lints each one. Nothing here touches the database. */
export function readMigrations(dir: string, queryFiles: QueryFiles): Migration[] | MigrateFailure {
  let metas: MigrationMeta[];
  let tags: string[];
  try {
    metas = readMigrationFiles({ migrationsFolder: dir });
    const journal = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    tags = journal.entries.map((entry) => entry.tag);
  } catch {
    return failure(1, "unreadable_migrations");
  }
  const migrations = metas.map((meta, i) => ({ ...meta, tag: tags[i] ?? "" }));
  for (const m of migrations) {
    const file = `${m.tag}.sql`;
    const sql = readFileSync(join(dir, file), "utf8");
    const phase = PHASE_LINE.exec(sql.split("\n")[0] ?? "")?.[1] as Phase | undefined;
    if (phase === undefined) return failure(1, "no_phase_header", { ...at(m), line: 1 });
    const problem: LintProblem | undefined = lintMigration(sql, phase, queryFiles)[0];
    if (problem !== undefined) return failure(1, `lint_${problem.rule}`, { ...at(m), line: problem.line });
  }
  return migrations;
}

/** Applies every pending migration, or explains why not. It logs the outcome; it never throws for an expected one. */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const migrations = readMigrations(options.dir, options);
  if (!Array.isArray(migrations)) return report(options.log, migrations);
  const client = await connect(options.connection, options.retryDelaysMs ?? [1000, 2000, 4000, 8000, 16000]);
  if (client === null) return report(options.log, failure(1, "connect_failed"));
  try {
    return report(options.log, await migrateAsMigrator(client, migrations, options));
  } catch (error) {
    // A query outside the migrations failed (the connection dropped): a fixed reason and the SQLSTATE, no message.
    return report(options.log, failure(1, "database", { sqlstate: sqlstateOf(error) }));
  } finally {
    // Ending the session also releases the advisory lock if a query above threw before the explicit unlock.
    await client.close();
  }
}

async function migrateAsMigrator(client: SQL, migrations: Migration[], options: MigrateOptions) {
  const [who] = await client<{ ok: boolean }[]>`SELECT current_user = 'migrator' AS ok`;
  if (who?.ok !== true) return failure(1, "not_migrator");
  if (!(await lock(client, options.lockWaitMs ?? 60_000))) return failure(1, "lock_timeout");
  const result = await migrateLocked(client, migrations, options.dir);
  await client`SELECT pg_advisory_unlock(${MIGRATE_LOCK_ID})`;
  return result;
}

async function migrateLocked(client: SQL, migrations: Migration[], dir: string): Promise<MigrateResult> {
  const [ledger] = await client<{ exists: boolean }[]>`SELECT to_regclass(${LEDGER}) IS NOT NULL AS exists`;
  const rows =
    ledger?.exists === true
      ? await client<{ hash: string; created_at: string }[]>`SELECT hash, created_at FROM drizzle.__drizzle_migrations`
      : [];
  // Drizzle keys a file by its journal time (`created_at` = `folderMillis`).
  const byTime = new Map(migrations.map((m) => [m.folderMillis, m]));
  const edited = rows.find((row) => (byTime.get(Number(row.created_at))?.hash ?? row.hash) !== row.hash);
  if (edited !== undefined) {
    return failure(2, "checksum_mismatch", at(byTime.get(Number(edited.created_at))));
  }
  // The database is newer than this code (a rollback deploy): the old code runs against the expand-compatible schema.
  const ahead = rows.filter((row) => !byTime.has(Number(row.created_at))).length;
  if (ahead > 0) return { ok: true, applied: [], ahead };

  const done = new Set(rows.map((row) => Number(row.created_at)));
  const pending = migrations.filter((m) => !done.has(m.folderMillis));
  const newest = Math.max(0, ...done);
  // Drizzle would skip this file without a word (drizzle-orm issue #5769): it was written before one already applied.
  const late = pending.find((m) => m.folderMillis <= newest);
  if (late !== undefined) return failure(3, "out_of_order", at(late));
  if (pending.length === 0) return { ok: true, applied: [], ahead: 0 };
  try {
    await drizzleMigrate(drizzle({ client }), { migrationsFolder: dir });
  } catch (error) {
    // Every pending file ran in one transaction, so none of them is applied.
    return failure(1, "sql_error", { sqlstate: sqlstateOf(error) });
  }
  return { ok: true, applied: pending.map((m) => m.tag), ahead: 0 };
}

/**
 * The Postgres SQLSTATE of a driver error, never its message (which can quote row values). Bun.sql puts the server's
 * code in `errno` and its own `ERR_POSTGRES_*` name in `code` (docs/runtime/sql.mdx, "Error Handling").
 */
function sqlstateOf(error: unknown): string | undefined {
  // Drizzle wraps the driver's error (drizzle-orm 0.45.4 DrizzleQueryError, `cause`).
  if (error instanceof Error && !(error instanceof SQL.PostgresError) && error.cause !== undefined) {
    return sqlstateOf(error.cause);
  }
  const errno = error instanceof SQL.PostgresError ? (error as { errno?: unknown }).errno : undefined;
  return typeof errno === "string" && SQLSTATE.test(errno) ? errno : undefined;
}

/** Waits for the session-level advisory lock, polling, so a second runner gives up cleanly after `waitMs`. */
async function lock(client: SQL, waitMs: number): Promise<boolean> {
  const until = Date.now() + waitMs;
  for (;;) {
    const [row] = await client<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${MIGRATE_LOCK_ID}) AS locked`;
    if (row?.locked === true) return true;
    if (Date.now() + LOCK_POLL_MS > until) return false;
    await sleep(LOCK_POLL_MS);
  }
}

/** Connects, retrying while Postgres is unreachable or still starting; a refusal from a running server is final. */
async function connect(connection: Connection, delaysMs: readonly number[]): Promise<SQL | null> {
  for (let attempt = 0; ; attempt += 1) {
    const client = new SQL({
      adapter: "postgres",
      ...connection,
      max: 1,
      connectionTimeout: 5,
      // A migration may take long; keep the one connection for the whole run.
      idleTimeout: 0,
      maxLifetime: 0,
      connection: { application_name: "migrate", lock_timeout: "5s", statement_timeout: "15min" },
    });
    try {
      await client`SELECT 1`;
      return client;
    } catch (error) {
      await client.close({ timeout: 0 }).catch(() => undefined); // nothing opened; there is nothing left to close
      const code = sqlstateOf(error);
      const retryable = code === undefined || code === "57P03"; // 57P03: the database system is starting up
      const delay = delaysMs[attempt];
      if (!retryable || delay === undefined) return null;
      await sleep(delay);
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function report(log: Logger, result: MigrateResult): MigrateResult {
  if (!result.ok) {
    const { reason, version, sqlstate } = result;
    log.error("migrate.failed", {
      reason,
      ...(version === undefined ? {} : { version }),
      ...(sqlstate ? { sqlstate } : {}),
    });
  } else if (result.ahead > 0) {
    log.warn("migrate.database_ahead", { count: result.ahead });
  } else {
    log.info("migrate.done", { count: result.applied.length });
  }
  return result;
}
