// Whether a plugin is switched off for everyone (migration 20261223033652_plugin_switch), as `backend`, which only reads
// it: an operator writes the rows (packages/db/src/plugin-switch-cli.ts). Read at every check and never kept, so a switch
// holds in every API process from its next check on.
import { createDb } from "@unset-sh/db";
import { pluginSwitch } from "@unset-sh/db/schema";
import { and, desc, eq } from "drizzle-orm";
import type { PluginSwitch } from "../../modules/plugins/broker.ts";
import type { Pool } from "./pool.ts";

export function createPluginSwitch(pool: Pool): PluginSwitch {
  const db = createDb(pool);
  return {
    async read(author, plugin) {
      const [row] = await db
        .select({ off: pluginSwitch.off, change: pluginSwitch.change })
        .from(pluginSwitch)
        .where(and(eq(pluginSwitch.author, author), eq(pluginSwitch.plugin, plugin)))
        .orderBy(desc(pluginSwitch.change))
        .limit(1);
      return row ?? { off: false, change: 0 };
    },
  };
}
