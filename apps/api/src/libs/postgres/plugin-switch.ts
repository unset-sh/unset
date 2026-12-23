// Whether a plugin is switched off for everyone (migration 20261223033652_plugin_switch), as `backend`, which only reads
// it: an operator writes the rows (packages/db/src/plugin-switch-cli.ts). Read at every check and never kept, so a switch
// holds in every API process from its next check on.
import type { PluginSwitch } from "../../modules/plugins/broker.ts";
import type { Pool } from "./pool.ts";

export function createPluginSwitch(pool: Pool): PluginSwitch {
  return {
    async read(author, plugin) {
      const [row] = (await pool`
        SELECT off, change FROM app.plugin_switch WHERE author = ${author} AND plugin = ${plugin}
         ORDER BY change DESC LIMIT 1`) as { off: boolean; change: number }[];
      return row ?? { off: false, change: 0 };
    },
  };
}
