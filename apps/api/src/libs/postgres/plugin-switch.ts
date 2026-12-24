// Whether one package of a plugin may run (migration 20261223042300_plugin_switch), as `backend`, which only reads it: the
// one approved last, while the plugin is not switched off for everyone. An operator writes the rows (packages/db/src/plugin-switch-cli.ts). Read at every check and never kept, so a switch
// holds in every API process from its next check on.
import { createDb } from "@unset-sh/db";
import { pluginRestore, pluginSwitch } from "@unset-sh/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type { PluginSwitch } from "../../modules/plugins/contracts.ts";
import type { Pool } from "./pool.ts";

/**
 * `approvalRequired`: a plugin nobody approved here is off. Without it, only while plugins still come from the package
 * store, such a plugin runs, as PLUGIN_PACKAGES names its package; but never once the database was restored from a
 * backup, which may be from before the plugin was switched off.
 */
export function createPluginSwitch(pool: Pool, options: { readonly approvalRequired: boolean }): PluginSwitch {
  const db = createDb(pool);
  const wasRestored = async () => (await db.select({ at: pluginRestore.at }).from(pluginRestore).limit(1)).length > 0;
  return {
    async read(author, plugin, approved) {
      const [row] = await db
        .select({ off: pluginSwitch.off, package: pluginSwitch.package, change: pluginSwitch.change })
        .from(pluginSwitch)
        .where(and(eq(pluginSwitch.author, author), eq(pluginSwitch.plugin, plugin)))
        .orderBy(desc(pluginSwitch.change))
        .limit(1);
      if (row === undefined) return { off: options.approvalRequired || (await wasRestored()), change: 0 };
      return { off: row.off || row.package !== approved, change: row.change };
    },
  };
}
