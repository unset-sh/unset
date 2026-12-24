// Drizzle owns SQL application and the v0 -> v1 ledger upgrade. This wrapper keeps Unset's role, session lock,
// checksum, ordering, rollback-deploy and expand/contract checks. Folder names identify v1 migrations;
// legacy-journal.json preserves the original millisecond identities so existing v0 ledgers can be checked before
// Drizzle upgrades them. SQL history is never regenerated.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Connection } from "@unset-sh/server-kit";
import { type ReservedSQL, SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate as drizzleMigrate } from "drizzle-orm/bun-sql/migrator";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import type { MigrateLogger } from "./migrate-log.ts";
import { sqlstateOf } from "./db.ts";
import { migrationsDir } from "./migrations-dir.ts";
import { type LintProblem, lintMigration, type Phase, type QueryFiles } from "./sql-lint.ts";

/**
 * The advisory lock key every run takes: "unse" in ASCII. Postgres keeps it for each database, so runs on one database
 * wait for each other. The migrations also alter roles, which the whole server shares: one server holds one deployment.
 */
export const MIGRATE_LOCK_ID = 0x756e7365;

/**
 * The repository's migrations, and the folder an index's `-- query:` path starts from: the API's, where the applied
 * files were written. The command skips that look-up, since its image holds only the API's own sources; the tests make it.
 */
export const MIGRATIONS = {
  dir: migrationsDir,
  root: join(import.meta.dirname, "../../../apps/api"),
  checkQueryFiles: true,
} as const;

export type MigrateOptions = {
  readonly connection: Connection;
  /** The migrations folder Drizzle Kit writes (drizzle.config.ts `out`). */
  readonly dir: string;
  /** The folder an index's `-- query:` file is looked up from (MIGRATIONS). */
  readonly root: string;
  /** False only in the migrate image, which holds no `-- query:` file (sqlLint's QueryFiles). */
  readonly checkQueryFiles: boolean;
  readonly log: MigrateLogger;
  /** Work done after a successful run in the session that still holds its lock, so two runs never interleave it. */
  readonly beforeUnlock?: (session: SQL) => Promise<void>;
  /** How long to wait for another run's lock. Default 60 s. */
  readonly lockWaitMs?: number;
  /** Waits between connection attempts while Postgres starts. Default 1, 2, 4, 8, 16 s (31 s in all). */
  readonly retryDelaysMs?: readonly number[];
};

/** Exit 1 error, 2 an applied file was edited, 3 the files and what is applied do not follow each other. */
export type MigrateFailure = {
  readonly ok: false;
  readonly exit: 1 | 2 | 3;
  readonly reason: string;
  /** The original ordinal, when the converted folder retains one. */
  readonly version?: number | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly sqlstate?: string | undefined;
};
/** `applied` names migration folders; `ahead` counts applied files this code does not have. */
export type MigrateResult = { readonly ok: true; readonly applied: string[]; readonly ahead: number } | MigrateFailure;

export type Migration = MigrationMeta & { readonly legacyMillis?: number };

/** Drizzle's default ledger, unchanged by the v1 upgrade. */
const LEDGER = "drizzle.__drizzle_migrations";
const PHASE_LINE = /^-- phase: (expand|contract)\s*$/;
const LOCK_POLL_MS = 250;
/** Contract files from this folder name on need `-- lock:` reasons; earlier ones are applied and cannot change. */
const LOCK_COMMENTS_FROM = "20261209";

/** The number and file of a migration, for a failure. */
const at = (m: Migration | undefined): Partial<MigrateFailure> => {
  if (m === undefined) return {};
  const ordinal = /^\d{14}_(\d{4})_/.exec(m.name)?.[1];
  return { ...(ordinal === undefined ? {} : { version: Number(ordinal) }), file: `${m.name}/migration.sql` };
};

const failure = (exit: 1 | 2 | 3, reason: string, extra: Partial<MigrateFailure> = {}): MigrateFailure => ({
  ok: false,
  exit,
  reason,
  ...extra,
});

/** Reads the files through Drizzle, oldest first; throws when there are none, or one is incomplete or malformed. */
export function loadMigrations(dir: string): Migration[] {
  // Upstream ignores directories without migration.sql. Refuse an incomplete migration rather than treating it
  // as an intentionally older checkout. Non-migration metadata files (including the legacy map) are ignored.
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\d{14}_/.test(entry.name) && !existsSync(join(dir, entry.name, "migration.sql"))) {
      throw new Error("incomplete migration");
    }
  }
  const legacy = readLegacyJournal(dir);
  const files = readMigrationFiles({ migrationsFolder: dir });
  // Upstream reads an empty folder as no migrations, against which every database looks current.
  if (files.length === 0) throw new Error("no migrations");
  return files.map((meta): Migration => {
    if (!/^\d{14}_.+/.test(meta.name) || !Number.isFinite(meta.folderMillis)) throw new Error("invalid migration name");
    const legacyMillis = legacy.get(meta.name);
    return { ...meta, ...(legacyMillis === undefined ? {} : { legacyMillis }) };
  });
}

/** Loads the files and lints each one. Nothing here touches the database. */
export function readMigrations(dir: string, queryFiles: QueryFiles): Migration[] | MigrateFailure {
  try {
    const migrations = loadMigrations(dir);
    for (const m of migrations) {
      const sql = readFileSync(join(dir, m.name, "migration.sql"), "utf8");
      const phase = PHASE_LINE.exec(sql.split("\n")[0] ?? "")?.[1] as Phase | undefined;
      if (phase === undefined) return failure(1, "no_phase_header", { ...at(m), line: 1 });
      const problem: LintProblem | undefined = lintMigration(sql, phase, queryFiles, {
        lockComments: m.name >= LOCK_COMMENTS_FROM,
      })[0];
      if (problem !== undefined) return failure(1, `lint_${problem.rule}`, { ...at(m), line: problem.line });
    }
    return migrations;
  } catch {
    return failure(1, "unreadable_migrations");
  }
}

/** A finite conversion record, not a second migration generator or ledger. */
function readLegacyJournal(dir: string): Map<string, number> {
  const file = join(dir, "legacy-journal.json");
  if (!existsSync(file)) return new Map();
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof value !== "object" || value === null || !("entries" in value) || !Array.isArray(value.entries)) {
    throw new Error("invalid legacy journal");
  }
  const result = new Map<string, number>();
  const times = new Set<number>();
  for (const entry of value.entries as unknown[]) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("name" in entry) ||
      !("when" in entry) ||
      typeof entry.name !== "string" ||
      !/^\d{14}_[\w-]+$/.test(entry.name) ||
      typeof entry.when !== "number" ||
      !Number.isSafeInteger(entry.when) ||
      entry.when <= 0 ||
      result.has(entry.name) ||
      times.has(entry.when)
    )
      throw new Error("invalid legacy journal entry");
    result.set(entry.name, entry.when);
    times.add(entry.when);
  }
  return result;
}

/** Applies every pending migration, or explains why not. It logs the outcome; it never throws for an expected one. */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const migrations = readMigrations(options.dir, options);
  if (!Array.isArray(migrations)) return report(options.log, migrations);
  const client = await connect(options.connection, "migrate", options.retryDelaysMs);
  if (client === null) return report(options.log, failure(1, "connect_failed"));
  let session: ReservedSQL | undefined;
  try {
    // One session for the whole run, since the lock is the session's. The pool would open another when it ends and go on
    // without the lock; a reserved one refuses every later statement.
    session = await client.reserve();
    return report(options.log, await migrateAsMigrator(session, migrations, options));
  } catch (error) {
    // A query outside the migrations failed: a fixed reason and the SQLSTATE, no message.
    const lost = session !== undefined && !(await answers(session));
    return report(options.log, failure(1, lost ? "connection_lost" : "database", { sqlstate: sqlstateOf(error) }));
  } finally {
    void session?.release();
    // Ending the session also releases the advisory lock if a query above threw before the explicit unlock.
    await client.close();
  }
}

const answers = (session: SQL): Promise<boolean> =>
  session`SELECT 1`.then(
    () => true,
    () => false,
  );

async function migrateAsMigrator(client: SQL, migrations: Migration[], options: MigrateOptions) {
  const [who] = await client<{ ok: boolean }[]>`SELECT current_user = 'migrator' AS ok`;
  if (who?.ok !== true) return failure(1, "not_migrator");
  if (!(await lock(client, options.lockWaitMs ?? 60_000))) return failure(1, "lock_timeout");
  const result = await migrateLocked(client, migrations, options.dir);
  if (result.ok) await options.beforeUnlock?.(client);
  await client`SELECT pg_advisory_unlock(${MIGRATE_LOCK_ID})`;
  return result;
}

type LedgerRow = { readonly hash: string; readonly created_at: string; readonly name: string | null };

/** The applied migrations. A v0 ledger has no `name` column, which reads as null. */
export const readLedger = (client: SQL): Promise<LedgerRow[]> => client<LedgerRow[]>`
  SELECT hash, created_at::text, to_jsonb(m)->>'name' AS name FROM drizzle.__drizzle_migrations m`;

/**
 * How the ledger stands to these files, for the command and the startup check alike:
 * `edited` some were applied from other SQL; `gone` it holds some from before its newest known one that have no file
 * here, so no rollback explains them; `mixed` it lacks some and holds newer unknown ones, so neither came from the
 * other; `late` it lacks some from before its newest one; `behind` it only lacks newer ones; `current` it holds them
 * all, and `ahead` more from a newer release.
 */
export type LedgerVerdict =
  | { readonly kind: "edited" | "mixed" | "late" | "behind"; readonly migrations: readonly [Migration, ...Migration[]] }
  /** The folder names, or the time where the original ledger holds no name. */
  | { readonly kind: "gone"; readonly names: readonly [string, ...string[]] }
  | { readonly kind: "current"; readonly ahead: number };

export function compareLedger(migrations: readonly Migration[], rows: readonly LedgerRow[]): LedgerVerdict {
  const byName = new Map(migrations.map((m) => [m.name, m]));
  const byLegacyTime = new Map(migrations.filter((m) => m.legacyMillis !== undefined).map((m) => [m.legacyMillis, m]));
  const known = rows.map((row) => ({
    row,
    migration: row.name === null ? byLegacyTime.get(Number(row.created_at)) : byName.get(row.name),
  }));
  const done = new Set(known.map(({ migration }) => migration));
  const unknown = known.filter(({ migration }) => migration === undefined).map(({ row }) => row);
  const newest = migrations.findLast((m) => done.has(m));
  const beforeNewest = (name: string) => newest !== undefined && name.localeCompare(newest.name) <= 0;
  // The original ledger has no names, only the milliseconds its files were generated at.
  const newestMillis = newest?.legacyMillis ?? 0;
  const [edited, ...moreEdited] = known.flatMap(({ row, migration }) =>
    migration && migration.hash !== row.hash ? [migration] : [],
  );
  if (edited !== undefined) return { kind: "edited", migrations: [edited, ...moreEdited] };
  const [gone, ...moreGone] = unknown
    .filter((row) => (row.name === null ? Number(row.created_at) < newestMillis : beforeNewest(row.name)))
    .map((row) => row.name ?? row.created_at);
  if (gone !== undefined) return { kind: "gone", names: [gone, ...moreGone] };
  const [missing, ...moreMissing] = migrations.filter((m) => !done.has(m));
  if (missing === undefined) return { kind: "current", ahead: unknown.length };
  if (unknown.length > 0) return { kind: "mixed", migrations: [missing, ...moreMissing] };
  // v1 can apply older missing folders; Unset refuses to introduce one before an applied migration.
  const [late, ...moreLate] = [missing, ...moreMissing].filter((m) => beforeNewest(m.name));
  if (late !== undefined) return { kind: "late", migrations: [late, ...moreLate] };
  return { kind: "behind", migrations: [missing, ...moreMissing] };
}

async function migrateLocked(client: SQL, migrations: Migration[], dir: string): Promise<MigrateResult> {
  const [ledger] = await client<{ exists: boolean }[]>`SELECT to_regclass(${LEDGER}) IS NOT NULL AS exists`;
  const rows = ledger?.exists === true ? await readLedger(client) : [];
  if (rows.some((row) => row.name === null) && !existsSync(join(dir, "legacy-journal.json"))) {
    return failure(1, "legacy_history_unavailable");
  }
  const verdict = compareLedger(migrations, rows);
  if (verdict.kind === "edited") return failure(2, "checksum_mismatch", at(verdict.migrations[0]));
  if (verdict.kind === "gone") return failure(3, "applied_file_missing", { file: `${verdict.names[0]}/migration.sql` });
  if (verdict.kind === "mixed") return failure(3, "mixed_history", at(verdict.migrations[0]));
  if (verdict.kind === "late") return failure(3, "out_of_order", at(verdict.migrations[0]));
  // The database is newer than this code (a rollback deploy): the old code runs against the expand-compatible schema.
  if (verdict.kind === "current" && verdict.ahead > 0) return { ok: true, applied: [], ahead: verdict.ahead };

  const pending: readonly Migration[] = verdict.kind === "behind" ? verdict.migrations : [];
  if (pending.length === 0 && rows.every((row) => row.name !== null)) return { ok: true, applied: [], ahead: 0 };
  try {
    // The upstream ledger upgrade and pending SQL use separate inner transactions. One outer transaction keeps
    // both atomic on Bun's supported savepoints, including an upgrade with no pending SQL.
    await drizzle({ client }).transaction((tx) => drizzleMigrate(tx, { migrationsFolder: dir }));
  } catch (error) {
    // Every pending file ran in one transaction, so none of them is applied.
    return failure(1, "sql_error", { sqlstate: sqlstateOf(error) });
  }
  return { ok: true, applied: pending.map((m) => m.name), ahead: 0 };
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
export async function connect(
  connection: Connection,
  applicationName: string,
  delaysMs: readonly number[] = [1000, 2000, 4000, 8000, 16000],
): Promise<SQL | null> {
  for (let attempt = 0; ; attempt += 1) {
    const client = new SQL({
      adapter: "postgres",
      ...connection,
      max: 1,
      connectionTimeout: 5,
      // A migration may take long; keep the one connection for the whole run.
      idleTimeout: 0,
      maxLifetime: 0,
      connection: { application_name: applicationName, lock_timeout: "5s", statement_timeout: "15min" },
    });
    try {
      await client`SELECT 1`;
      return client;
    } catch (error) {
      // Nothing opened, so there is nothing left to close.
      await client.close({ timeout: 0 }).catch(() => undefined);
      const code = sqlstateOf(error);
      const retryable = code === undefined || code === "57P03"; // 57P03: the database system is starting up
      const delay = delaysMs[attempt];
      if (!retryable || delay === undefined) return null;
      await sleep(delay);
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function report(log: MigrateLogger, result: MigrateResult): MigrateResult {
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
