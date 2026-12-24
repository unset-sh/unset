// `bun packages/db/src/plugin-switch-cli.ts off <author DID> <plugin> --by <operator> --reason <text>` switches a plugin
// off for everyone; `on <author DID> <plugin> <package id> …` approves that one package, and no other then runs, whatever
// image an API process has. It takes only a package in this image's own list, so a mistyped id approves nothing; `off`
// needs no list. Each writes down who did it and why (app.plugin_switch, ADR 0014). It runs
// once as `plugin_operator`, a login that can add such rows and nothing else; PG_USER names another, such as `migrator`
// where that login has no password. No role of a running service may write the table; every API process
// reads the new row at its next check, so nothing is restarted. Exit 0 done, 1 not done, 2 wrong usage; a configuration
// problem exits 78 (bootOrExit).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SQL } from "bun";
import { bootOrExit, connectionOf, defineConfig, postgresFields } from "@unset-sh/server-kit";
import { connect } from "./migrate.ts";

const switchConfig = defineConfig(postgresFields({ user: "plugin_operator" }));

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
function isListed(list: string, author: string, plugin: string, approved: string): boolean {
  try {
    const entries: unknown = JSON.parse(readFileSync(list, "utf8"));
    return (
      Array.isArray(entries) &&
      entries.some(
        (entry: Record<string, unknown> | null) =>
          entry?.author === author && entry?.name === plugin && entry?.hash === approved,
      )
    );
  } catch {
    // Nothing can be approved without the list, and the caller says so.
    return false;
  }
}

/** How the command ended: its exit code and the line it says, an error's on stderr. */
export type SwitchEnd = { readonly exit: 0 | 1 | 2; readonly says: string };

/**
 * Does what the command line asks for. `database` is opened only for a change that may be made, and answers null when it
 * cannot be reached; `list` is the approved list to go by.
 */
export async function runSwitch(
  args: readonly string[],
  database: () => Promise<SQL | null>,
  list = APPROVED_LIST,
): Promise<SwitchEnd> {
  const change = readChange(args);
  if (change === null) return { exit: 2, says: USAGE };
  if (change.package !== null && !isListed(list, change.author, change.plugin, change.package))
    return {
      exit: 1,
      says: "plugin-switch: not approved, nothing was changed; this image's packages/plugins/approved.json has no such author, plugin and package id\n",
    };
  const client = await database();
  if (client === null) return { exit: 1, says: "plugin-switch: not switched; the database cannot be reached\n" };
  const state = change.package === null ? "off" : "on";
  try {
    const made = await switchPlugin(client, change);
    return { exit: 0, says: made === null ? `already ${state}\n` : `${state}, change ${made}\n` };
  } catch {
    return { exit: 1, says: "plugin-switch: not switched; check the names, then run it again\n" };
  } finally {
    await client.close();
  }
}

if (import.meta.main) {
  const database = () => connect(connectionOf(bootOrExit(switchConfig)), "plugin-switch");
  const { exit, says } = await runSwitch(process.argv.slice(2), database);
  (exit === 0 ? process.stdout : process.stderr).write(says);
  process.exitCode = exit;
}
