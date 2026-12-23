// `bun packages/db/src/plugin-switch-cli.ts off <author DID> <plugin> --by <operator> --reason <text>` switches a plugin
// off for everyone; `on <author DID> <plugin> <package id> …` approves that one package, and no other then runs, whatever
// image an API process has. It takes only a package in this image's own list, so a mistyped id approves nothing; `off`
// needs no list. Each writes down who did it and why (app.plugin_switch, ADR 0014). It runs once
// with the `migrator` credentials, as the migrations do, since no runtime role may write the table; every API process
// reads the new row at its next check, so nothing is restarted. Exit 0 done, 1 not done, 2 wrong usage; a configuration
// problem exits 78 (bootOrExit).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SQL } from "bun";
import { bootOrExit, connectionOf } from "@unset-sh/server-kit";
import { migrateConfig } from "./migrate-cli.ts";
import { connect } from "./migrate.ts";

export type PluginSwitchChange = {
  readonly author: string;
  readonly plugin: string;
  /** The id of the package to approve; null switches the plugin off. */
  readonly package: string | null;
  readonly operator: string;
  readonly reason: string;
};

/**
 * Adds the change, and answers its number; null when the plugin already stands that way. Throws when another change was
 * made at the same moment (the key refuses the second) or a value is not one the table takes.
 */
export async function switchPlugin(client: SQL, change: PluginSwitchChange): Promise<number | null> {
  const { author, plugin, package: approved, operator, reason } = change;
  const off = approved === null;
  const [row] = (await client`
    INSERT INTO app.plugin_switch (author, plugin, change, off, package, reason, operator)
    SELECT ${author}::text, ${plugin}::text, coalesce(max(change), 0) + 1, ${off}::boolean, ${approved}::text, ${reason}::text, ${operator}::text
      FROM app.plugin_switch WHERE author = ${author} AND plugin = ${plugin}
    HAVING (array_agg(off ORDER BY change DESC))[1] IS DISTINCT FROM ${off}::boolean
        OR (array_agg(package ORDER BY change DESC))[1] IS DISTINCT FROM ${approved}::text
    RETURNING change`) as { change: number }[];
  return row?.change ?? null;
}

const USAGE =
  "usage: plugin-switch-cli.ts off <author DID> <plugin> --by <operator> --reason <text>\n" +
  "       plugin-switch-cli.ts on <author DID> <plugin> <package id> --by <operator> --reason <text>\n";

/** A package's id: the SHA-256 of its index, as packages/plugins/approved.json lists it. */
const PACKAGE_ID = /^[0-9a-f]{64}$/;

/** The change the command line asks for; null when it is not one. */
export function readChange(args: readonly string[]): PluginSwitchChange | null {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { by: { type: "string" }, reason: { type: "string" } },
    });
    const [to, author, plugin, approved = null, ...rest] = positionals;
    if (author === undefined || plugin === undefined || rest.length > 0) return null;
    if (approved === null ? to !== "off" : to !== "on" || !PACKAGE_ID.test(approved)) return null;
    if (!values.by || !values.reason) return null;
    return { author, plugin, package: approved, operator: values.by, reason: values.reason };
  } catch {
    return null;
  }
}

/** The approved packages in the repository and in the image alike. */
const APPROVED_LIST = join(import.meta.dir, "../../plugins/approved.json");

/** Whether the list names exactly this author's plugin with this package; false when there is no list to read. */
function isListed(author: string, plugin: string, approved: string): boolean {
  try {
    const list: unknown = JSON.parse(readFileSync(APPROVED_LIST, "utf8"));
    return (
      Array.isArray(list) &&
      list.some(
        (entry: Record<string, unknown> | null) =>
          entry?.author === author && entry?.name === plugin && entry?.hash === approved,
      )
    );
  } catch {
    // Nothing can be approved without the list, and the caller says so.
    return false;
  }
}

if (import.meta.main) {
  const change = readChange(process.argv.slice(2));
  if (change === null) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  if (change.package !== null && !isListed(change.author, change.plugin, change.package)) {
    process.stderr.write(
      "plugin-switch: not approved, nothing was changed; this image's packages/plugins/approved.json has no such author, plugin and package id\n",
    );
    process.exit(1);
  }
  const client = await connect(connectionOf(bootOrExit(migrateConfig)), "plugin-switch");
  if (client === null) {
    process.stderr.write("plugin-switch: not switched; the database cannot be reached\n");
    process.exit(1);
  }
  const state = change.package === null ? "off" : "on";
  try {
    const made = await switchPlugin(client, change);
    process.stdout.write(made === null ? `already ${state}\n` : `${state}, change ${made}\n`);
  } catch {
    process.stderr.write("plugin-switch: not switched; check the names, then run it again\n");
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}
