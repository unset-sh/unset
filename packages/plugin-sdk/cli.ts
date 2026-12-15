#!/usr/bin/env bun
// The plugin author's command line: `unset-plugin validate <folder>` reads a plugin as Core will.
import { checkPlugin } from "@unset-sh/plugin-contract/check";

const USAGE = "usage: unset-plugin validate <plugin folder>";
const say = (line: string) => process.stdout.write(`${line}\n`);
const warn = (line: string) => process.stderr.write(`${line}\n`);

const [command, folder] = process.argv.slice(2);
if (command !== "validate" || folder === undefined) {
  warn(USAGE);
  process.exit(2);
}
const result = await checkPlugin(folder);
if (!result.ok) {
  for (const problem of result.problems) warn(`refused: ${problem}`);
  process.exit(1);
}
say(`ok: ${result.summary}`);
