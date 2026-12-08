// Checks a plugin's folder as Core will read it: `bun packages/plugin-contract/validate.ts <folder>`. Prints why a
// manifest is refused, the fields Core ignores, and files the manifest names that are missing; exits 1 when Core would
// refuse the package.
import { join } from "node:path";
import { ignoredFields, parseManifest } from "./manifest.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);
const warn = (line: string) => process.stderr.write(`${line}\n`);

const folder = process.argv[2];
if (folder === undefined) {
  warn("usage: bun packages/plugin-contract/validate.ts <plugin folder>");
  process.exit(2);
}
const raw: unknown = await Bun.file(join(folder, "manifest.json"))
  .json()
  .catch((error: unknown) => ({ unreadable: String(error) }));
const manifest = parseManifest(raw);
for (const field of ignoredFields(raw)) warn(`ignored: "${field}" is not a manifest field Core reads`);
if ("refused" in manifest) {
  warn(`refused: ${manifest.refused}: ${manifest.why}`);
  process.exit(1);
}
const missing = [];
for (const file of [manifest.backend, manifest.ui])
  if (!(await Bun.file(join(folder, file)).exists())) missing.push(file);
for (const file of missing) warn(`refused: ${file} is named in the manifest but missing`);
if (missing.length > 0) process.exit(1);
say(`ok: ${manifest.name} ${manifest.version}, ${manifest.operations.length} operations`);
