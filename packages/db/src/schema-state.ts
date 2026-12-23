// The check a process makes before it uses the database: every migration this code holds is applied, from the same SQL.
// It only reads the ledger, as the process's own runtime role; packages/db's command is what applies migrations.
import type { Connection } from "@unset-sh/server-kit";
import { compareLedger, connect, loadMigrations, type Migration, readLedger } from "./migrate.ts";
import { sqlstateOf } from "./db.ts";
import { migrationsDir } from "./migrations-dir.ts";

export type SchemaState =
  /** `ahead` counts applied migrations this code does not have: an older release after a rollback. */
  | { readonly ok: true; readonly ahead: number }
  | {
      readonly ok: false;
      readonly reason:
        | "unreadable_migrations"
        | "connect_failed"
        | "ledger_unreadable"
        | "checksum_mismatch"
        | "mixed_history"
        | "behind";
      /** The migrations not applied, or applied from other SQL. */
      readonly count?: number;
      readonly sqlstate?: string;
    };

const REASONS = { edited: "checksum_mismatch", mixed: "mixed_history", behind: "behind" } as const;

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
    if (verdict.kind === "current") return { ok: true, ahead: verdict.ahead };
    return { ok: false, reason: REASONS[verdict.kind], count: verdict.migrations.length };
  } catch (error) {
    const sqlstate = sqlstateOf(error);
    return { ok: false, reason: "ledger_unreadable", ...(sqlstate === undefined ? {} : { sqlstate }) };
  } finally {
    await client.close();
  }
}
