// Runs a plugin's backend once in the real isolate, for its author: `bun apps/plugin-runner/src/dev.ts <folder> [input]`.
// Core is the SDK's fake (@unset-sh/plugin-sdk/testing), so nothing reaches a member. Prints each call Core answered,
// the plugin's console output and error, the outcome, and what it stored or sent.
import { join } from "node:path";
import { parseManifest } from "@unset-sh/plugin-contract";
import { fakeCore } from "@unset-sh/plugin-sdk/testing";
import { createWorkerdRunner } from "./workerd.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);
const [folder, inputArg = "{}"] = process.argv.slice(2);
if (folder === undefined) {
  say('usage: bun apps/plugin-runner/src/dev.ts <plugin folder> [input JSON, e.g. \'{"action":"get"}\']');
  process.exit(2);
}

const raw: unknown = await Bun.file(join(folder, "manifest.json"))
  .json()
  .catch((error: unknown) => {
    say(`manifest.json unreadable: ${String(error)}`);
    process.exit(1);
  });
const manifest = parseManifest(raw);
if ("refused" in manifest) {
  say(`manifest refused: ${manifest.refused}: ${manifest.why}`);
  process.exit(1);
}
const input: unknown = JSON.parse(inputArg);
const fake = fakeCore({ manifest });
// A short parent directory: workerd's unix socket paths are limited, and macOS's $TMPDIR is long.
const runner = await createWorkerdRunner({ debug: true, report: (line) => say(`  ${line}`), tmp: "/tmp" });
const outcome = await runner.run({
  plugin: manifest.name,
  backend: await Bun.file(join(folder, manifest.backend)).text(),
  input,
  timeoutMs: 10_000,
  onCall: async ({ operation, input: callInput }) => {
    const result = await fake.call(operation, callInput);
    say(`call ${String(operation)} ${JSON.stringify(callInput)} -> ${JSON.stringify(result)}`);
    return result;
  },
});
await Bun.sleep(100);
await runner.close();

say(`outcome ${JSON.stringify(outcome)}`);
if (fake.stored.size > 0) say(`stored ${JSON.stringify(Object.fromEntries(fake.stored))}`);
for (const notice of fake.notices) say(`notice ${JSON.stringify(notice)}`);
process.exit(outcome.ok ? 0 : 1);
