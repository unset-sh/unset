// Members' plugin installations (migration 20261207052731_plugin_installation), as `backend`: the authority the plugin
// broker reads on every call. Each statement names one member's DID, the caller's own, except `granting`, which the
// plugin worker pages through to find whom to run a plugin for. Both that and `get` leave out a member whose erasure began
// (app.erasure_pending), so nothing starts or goes on for them; `list` keeps them, since the erasure deletes by it.
import { isOperation } from "@unset-sh/plugin-contract";
import type { InstallationState, InstallationStore } from "../../domains/plugins/index.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { Pool } from "./pool.ts";

type Row = { plugin: string; enabled: boolean; operations: string[]; author: string | null };

// An operation this build no longer offers is dropped on read, so it grants nothing.
const stateOf = (row: Row): InstallationState => ({
  enabled: row.enabled,
  operations: row.operations.filter(isOperation),
  ...(row.author === null ? {} : { author: row.author }),
});

export function createPluginInstallations(pool: Pool): InstallationStore {
  return {
    async list(did) {
      const rows = (await pool`
        SELECT plugin, enabled, operations, author FROM app.plugin_installation WHERE did = ${did}`) as Row[];
      return new Map(rows.map((row) => [row.plugin, stateOf(row)]));
    },
    async get(did, plugin) {
      const [row] = (await pool`
        SELECT plugin, enabled, operations, author, extract(epoch FROM updated_at)::text AS version FROM app.plugin_installation
         WHERE did = ${did} AND plugin = ${plugin}
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})`) as (Row & { version: string })[];
      return row === undefined ? null : { ...stateOf(row), version: row.version };
    },
    async save(did, plugin, state) {
      await pool`
        INSERT INTO app.plugin_installation (did, plugin, enabled, operations, author, updated_at)
        VALUES (${did}, ${plugin}, ${state.enabled}, ${JSON.stringify(state.operations)}::text::jsonb,
          ${state.author ?? null}, now())
        ON CONFLICT (did, plugin) DO UPDATE SET enabled = excluded.enabled, operations = excluded.operations,
          author = excluded.author, updated_at = excluded.updated_at`;
    },
    async granting(operation, after, limit) {
      const rows = (await pool`
        SELECT did, plugin FROM app.plugin_installation AS installation
         WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending AS erasure WHERE erasure.did = installation.did)
           AND enabled AND operations @> ${JSON.stringify([operation])}::text::jsonb
           AND (${after?.did ?? null}::text IS NULL OR (did, plugin) > (${after?.did ?? ""}, ${after?.plugin ?? ""}))
         ORDER BY did, plugin
         LIMIT ${limit}::int`) as { did: Did; plugin: string }[];
      return rows;
    },
    async remove(did, plugin) {
      await pool`DELETE FROM app.plugin_installation WHERE did = ${did} AND plugin = ${plugin}`;
    },
  };
}
