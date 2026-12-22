// The migration command's log events, on the shared structured logger (@unset-sh/server-kit).
import { defineLogger } from "@unset-sh/server-kit";

const EVENTS = [
  // The database is ahead of this code (a rollback deploy), a migration failed (its version and Postgres SQLSTATE,
  // never the error message, which can carry data), and the run finished.
  "migrate.database_ahead",
  "migrate.failed",
  "migrate.done",
  // The runtime roles' passwords set from their secret files after the migrations (the count of roles, never a name).
  "migrate.passwords_set",
] as const;

export const createMigrateLogger = defineLogger(EVENTS, () => "internal.error");
export type MigrateLogger = ReturnType<typeof createMigrateLogger>;
