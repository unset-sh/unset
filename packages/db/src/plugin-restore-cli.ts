// `bun packages/db/src/plugin-restore-cli.ts`: after a restore from a backup and before the API starts, marks every
// plugin installation to be accepted again. The backup may hold a permission its member has taken back since. To keep
// installations running after a restore, leave this step out of the runbook (deploy/environments/staging/backup). It
// runs once with the `migrator` credentials, as the migrations do. Exit 0 done, 1 not done; a configuration problem
// exits 78 (bootOrExit).
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

/** Marks them all; answers how many were not marked yet. */
export async function askAllAgain(client: SQL): Promise<number> {
  const marked = (await client`
    UPDATE app.plugin_installation SET ask_again = true, updated_at = now() WHERE NOT ask_again RETURNING 1`) as unknown[];
  return marked.length;
}

if (import.meta.main) {
  const client = await connect(connectionOf(bootOrExit(migrateConfig)), "plugin-restore");
  if (client === null) {
    process.stderr.write("plugin-restore: not done; the database cannot be reached\n");
    process.exit(1);
  }
  try {
    process.stdout.write(`${await askAllAgain(client)} installations are off until accepted again\n`);
  } catch {
    process.stderr.write("plugin-restore: not done; run it again before the API starts\n");
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
