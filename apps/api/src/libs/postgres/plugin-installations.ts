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
import { parseDid } from "../../shared/identity/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";

/** What a plugin needs to store values, as the JSON array that `@>` looks for. */
const STORING = sql`'["sh.unset.plugin.storage.write"]'::jsonb`;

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
          version: sql<string>`extract(epoch FROM ${pluginInstallation.updatedAt})::text`,
        })
        .from(pluginInstallation)
        .where(eq(pluginInstallation.did, did));
      return new Map(rows.map((row) => [row.plugin, { ...stateOf(row), version: row.version }]));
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
    async save({ did, userId }, plugin, state, since) {
      const [enabled, operations] = [
        sql`${state.enabled}::boolean`,
        sql`${JSON.stringify(state.operations)}::text::jsonb`,
      ];
      const [author, askAgain] = [sql`${state.author ?? null}::text`, sql`${state.askAgain === true}::boolean`];
      // One statement either way, so nothing comes between the comparison and the write. The time moves on even when the
      // clock did not: it is the version.
      const written =
        since === null
          ? sql`INSERT INTO app.plugin_installation AS held (did, plugin, enabled, operations, author, ask_again, updated_at)
                SELECT ${did}::text, ${plugin}::text, ${enabled}, ${operations}, ${author}, ${askAgain}, now()
                  FROM account WHERE stands = 'here'
                ON CONFLICT (did, plugin) DO NOTHING
                RETURNING updated_at`
          : sql`UPDATE app.plugin_installation AS held
                   SET enabled = ${enabled}, operations = ${operations}, author = ${author}, ask_again = ${askAgain},
                       updated_at = greatest(now(), held.updated_at + interval '1 microsecond')
                  FROM account
                 WHERE stands = 'here' AND held.did = ${did} AND held.plugin = ${plugin}
                   AND extract(epoch FROM held.updated_at)::text = ${since}
                RETURNING held.updated_at`;
      const [row] = await db.execute<{ stands: string; version: string | null }>(sql`
        WITH account AS MATERIALIZED (SELECT app.hold_account(${did}, ${userId}::uuid) AS stands), written AS (${written})
        SELECT stands, (SELECT extract(epoch FROM updated_at)::text FROM written) AS version FROM account`);
      // What it may do is written elsewhere next, so a save that was refused must not look done.
      if (row?.stands !== "here") throw new StoreError("store.superseded");
      return row.version;
    },
    async remove(did, plugin, version) {
      await db
        .delete(pluginInstallation)
        .where(
          and(
            eq(pluginInstallation.did, did),
            eq(pluginInstallation.plugin, plugin),
            version === undefined
              ? undefined
              : sql`extract(epoch FROM ${pluginInstallation.updatedAt})::text = ${version}`,
          ),
        );
    },
    // Both change the version, so a run under way loses what its member no longer agrees to.
    async keepAsked({ author, name, operations }, signal) {
      signal?.throwIfAborted();
      const asked = JSON.stringify(operations);
      const changed = await db.execute(sql`
        UPDATE app.plugin_installation AS held
           SET operations = (SELECT coalesce(jsonb_agg(operation), '[]') FROM jsonb_array_elements(held.operations) AS operation
                              WHERE ${asked}::text::jsonb @> operation),
               writes_ending = writes_ending OR (operations @> ${STORING} AND NOT ${asked}::text::jsonb @> ${STORING}),
               updated_at = now()
         WHERE plugin = ${name} AND author = ${author} AND NOT ${asked}::text::jsonb @> operations
        RETURNING 1`);
      return changed.length;
    },
    async askAgainUnless(approved, signal) {
      signal?.throwIfAborted();
      const list = JSON.stringify(approved.map(({ author, name }) => ({ author, name })));
      const changed = await db.execute(sql`
        UPDATE app.plugin_installation AS held
           SET ask_again = true, writes_ending = writes_ending OR (operations @> ${STORING} AND author IS NOT NULL),
               updated_at = now()
         WHERE NOT ask_again AND NOT EXISTS (
           SELECT 1 FROM jsonb_to_recordset(${list}::text::jsonb) AS approved(author text, name text)
            WHERE approved.author = held.author AND approved.name = held.plugin)
        RETURNING 1`);
      return changed.length;
    },
    async writesToEnd(signal) {
      signal?.throwIfAborted();
      const rows = await db.execute<{ did: string; author: string; name: string; version: string }>(sql`
        SELECT did, author, plugin AS name, extract(epoch FROM updated_at)::text AS version FROM app.plugin_installation
         WHERE writes_ending AND author IS NOT NULL AND updated_at > now() - interval '1 day'
         ORDER BY updated_at, did, plugin`);
      return rows.flatMap(({ did, ...row }) => {
        const member = parseDid(did);
        return member === null ? [] : [{ did: member, ...row }];
      });
    },
    // The time stays: it is the version, and a run that still may would lose its installation with it.
    async writesEnded({ did, name, version }) {
      await db
        .update(pluginInstallation)
        .set({ writesEnding: false })
        .where(
          and(
            eq(pluginInstallation.did, did),
            eq(pluginInstallation.plugin, name),
            sql`extract(epoch FROM ${pluginInstallation.updatedAt})::text = ${version}`,
          ),
        );
    },
  };
}
