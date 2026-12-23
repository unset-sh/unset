// The startup check of every process that uses Postgres: it ends the process, before a pool opens, unless each
// migration this release holds is applied (packages/db schema-state.ts). A database ahead of it is a rollback, and runs.
// So does one where logins may take advisory locks they do not need, which only the superuser can change: it is reported.
import type { Connection } from "@unset-sh/server-kit";
import { schemaState } from "@unset-sh/db/schema-state";
import type { Logger } from "../../shared/log/index.ts";

export async function requireSchema(connection: Connection, log: Logger): Promise<void> {
  const state = await schemaState({ connection });
  if (state.ok) {
    if (state.ahead > 0) log.warn("database.schema_ahead", { count: state.ahead });
    if (state.openRights !== undefined) log.error("database.rights_open", { count: state.openRights });
    return;
  }
  const { reason, count, sqlstate } = state;
  log.error("database.schema_refused", {
    reason,
    ...(count === undefined ? {} : { count }),
    ...(sqlstate === undefined ? {} : { sqlstate }),
  });
  process.exit(1);
}
