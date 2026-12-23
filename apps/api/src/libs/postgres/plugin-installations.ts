// Members' plugin installations (migration 20261207052731_plugin_installation), as `backend`: the authority the plugin
// broker reads on every call. Each statement names one member's DID, the caller's own. `get` and `held` leave out a member whose erasure began
// (app.erasure_pending), so nothing starts or goes on for them; `list` keeps them, since the erasure deletes by it.
// Raw SQL for the version, the time as Postgres holds it, and for the JSON, which is bound as text.
import { createDb } from "@unset-sh/db";
import { and, eq, sql } from "drizzle-orm";
import { pluginInstallation } from "@unset-sh/db/schema";
import { isOperation } from "@unset-sh/plugin-contract";
import type { HeldInstallations, InstallationState, InstallationStore } from "../../modules/plugins/broker.ts";
import type { ConsentStore } from "../../modules/plugins/contracts.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

type Row = { plugin: string; enabled: boolean; operations: string[]; author: string | null; ask_again: boolean };

// An operation this build no longer offers is dropped on read, so it grants nothing.
const stateOf = (row: Row): InstallationState => ({
  enabled: row.enabled,
  operations: row.operations.filter(isOperation),
  ...(row.author === null ? {} : { author: row.author }),
  ...(row.ask_again ? { askAgain: true } : {}),
});

export function createPluginInstallations(pool: Pool): InstallationStore & HeldInstallations & ConsentStore {
  const db = createDb(pool);
  return {
    async list(did) {
      const rows = await db
        .select({
          plugin: pluginInstallation.plugin,
          enabled: pluginInstallation.enabled,
          operations: sql<string[]>`${pluginInstallation.operations}`,
          author: pluginInstallation.author,
          ask_again: pluginInstallation.askAgain,
        })
        .from(pluginInstallation)
        .where(eq(pluginInstallation.did, did));
      return new Map(rows.map((row) => [row.plugin, stateOf(row)]));
    },
    async get(did, plugin) {
      const [row] = await db.execute<Row & { version: string }>(sql`
        SELECT plugin, enabled, operations, author, ask_again, extract(epoch FROM updated_at)::text AS version FROM app.plugin_installation
         WHERE did = ${did} AND plugin = ${plugin}
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})`);
      return row === undefined ? null : { ...stateOf(row), version: row.version };
    },
    async held(did) {
      const rows = await db.execute<
        Row & {
          version: string;
        }
      >(sql`
        SELECT plugin, enabled, operations, author, ask_again, extract(epoch FROM updated_at)::text AS version FROM app.plugin_installation
         WHERE did = ${did} AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})`);
      return new Map(rows.map((row) => [row.plugin, { ...stateOf(row), version: row.version }]));
    },
    async save({ did, userId }, plugin, state) {
      const saved = await db.execute(sql`
        INSERT INTO app.plugin_installation (did, plugin, enabled, operations, author, ask_again, updated_at)
        SELECT ${did}::text, ${plugin}::text, ${state.enabled}::boolean, ${JSON.stringify(state.operations)}::text::jsonb,
               ${state.author ?? null}::text, ${state.askAgain === true}::boolean, now()
         WHERE app.hold_account(${did}, ${userId}::uuid) = 'here'
        ON CONFLICT (did, plugin) DO UPDATE SET enabled = excluded.enabled, operations = excluded.operations,
          author = excluded.author, ask_again = excluded.ask_again, updated_at = excluded.updated_at
        RETURNING did`);
      // What it may do is written elsewhere next, so a save that was refused must not look done.
      if (saved.length === 0) throw new StoreError("store.superseded");
    },
    async remove(did, plugin) {
      await db
        .delete(pluginInstallation)
        .where(and(eq(pluginInstallation.did, did), eq(pluginInstallation.plugin, plugin)));
    },
    // Both change the version, so a run under way loses what its member no longer agrees to.
    async keepAsked({ author, name, operations }, signal) {
      signal?.throwIfAborted();
      const asked = JSON.stringify(operations);
      const changed = await db.execute(sql`
        UPDATE app.plugin_installation AS held
           SET operations = (SELECT coalesce(jsonb_agg(operation), '[]') FROM jsonb_array_elements(held.operations) AS operation
                              WHERE ${asked}::text::jsonb @> operation),
               updated_at = now()
         WHERE plugin = ${name} AND author = ${author} AND NOT ${asked}::text::jsonb @> operations
        RETURNING 1`);
      return changed.length;
    },
    async askAgainUnless(approved, signal) {
      signal?.throwIfAborted();
      const list = JSON.stringify(approved.map(({ author, name }) => ({ author, name })));
      const changed = await db.execute(sql`
        UPDATE app.plugin_installation AS held SET ask_again = true, updated_at = now()
         WHERE NOT ask_again AND NOT EXISTS (
           SELECT 1 FROM jsonb_to_recordset(${list}::text::jsonb) AS approved(author text, name text)
            WHERE approved.author = held.author AND approved.name = held.plugin)
        RETURNING 1`);
      return changed.length;
    },
  };
}
