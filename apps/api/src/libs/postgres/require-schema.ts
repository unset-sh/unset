// The startup check of every process that uses Postgres: it ends the process, before a pool opens, unless each
// migration this release holds is applied (packages/db schema-state.ts). A database ahead of it is a rollback, and runs.
// Where logins have rights they do not need, which only the superuser can take, it is reported; where members are real the
// process ends too.
import type { Connection } from "@unset-sh/server-kit";
import { schemaState, type SchemaState } from "@unset-sh/db/schema-state";
import type { Logger } from "../../shared/log/index.ts";

const refusal = ({ ok: _, ...rest }: Extract<SchemaState, { ok: false }>) => rest;

export async function requireSchema(
  connection: Connection,
  log: Logger,
  { membersAreReal }: { readonly membersAreReal: boolean },
): Promise<void> {
  const state = await schemaState({ connection });
  if (state.ok && state.ahead > 0) log.warn("database.schema_ahead", { count: state.ahead });
  if (state.ok && (state.openRights === undefined || !membersAreReal)) {
    if (state.openRights !== undefined) log.error("database.rights_open", state.openRights);
    return;
  }
  const { reason, ...details } = state.ok ? { reason: "rights_open", ...state.openRights } : refusal(state);
  log.error("database.schema_refused", { reason, ...details });
  process.exit(1);
}
