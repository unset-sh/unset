// `bun packages/db/src/plugin-restore-cli.ts`: after a restore from a backup and before the API starts, switches every
// plugin off for everyone and marks every installation to be accepted again. The backup may hold an approval an operator
// has withdrawn since, and a permission its member has taken back since. A plugin runs again once an operator approves its
// package (plugin-switch-cli.ts) and its member accepts it. To keep plugins running after a restore, leave this step out
// of the runbook (deploy/environments/staging/backup). It runs once with the `migrator` credentials, as the migrations do.
// Exit 0 done, 1 not done; a configuration problem exits 78 (bootOrExit).
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

export type Held = {
  /** Plugins that were not switched off yet. */
  readonly plugins: number;
  /** Installations that were not marked yet. */
  readonly installations: number;
};

/**
 * Does all of it or nothing. A plugin that is installed but was never approved counts too: from the package store it
 * runs. For one the backup knows nothing of, the restore itself is on record, and the API takes it as off.
 */
export const holdPlugins = (client: SQL): Promise<Held> =>
  client.begin(async (tx) => {
    await tx`INSERT INTO app.plugin_restore DEFAULT VALUES`;
    const off = (await tx`
      INSERT INTO app.plugin_switch (author, plugin, change, off, reason, operator)
      SELECT author, plugin, coalesce(max(change), 0) + 1, true, 'the database was restored from a backup', 'plugin-restore'
        FROM (SELECT author, plugin, change, off FROM app.plugin_switch
              UNION ALL
              SELECT DISTINCT author, plugin, 0, false FROM app.plugin_installation WHERE author IS NOT NULL) AS known
       GROUP BY author, plugin
      HAVING NOT (array_agg(off ORDER BY change DESC))[1]
      RETURNING 1`) as unknown[];
    const marked = (await tx`
      UPDATE app.plugin_installation SET ask_again = true, updated_at = now() WHERE NOT ask_again RETURNING 1`) as unknown[];
    return { plugins: off.length, installations: marked.length };
  });

if (import.meta.main) {
  const client = await connect(connectionOf(bootOrExit(migrateConfig)), "plugin-restore");
  if (client === null) {
    process.stderr.write("plugin-restore: not done; the database cannot be reached\n");
    process.exit(1);
  }
  try {
    const { plugins, installations } = await holdPlugins(client);
    process.stdout.write(
      `${plugins} plugins are off until approved again, ${installations} installations until accepted again\n`,
    );
  } catch {
    process.stderr.write("plugin-restore: not done; run it again before the API starts\n");
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
