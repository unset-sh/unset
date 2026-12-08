// Checks a plugin's folder as Core will read it: `bun packages/plugin-contract/validate.ts <folder>`. Prints why a
// manifest is refused, the fields Core ignores, and files the manifest names that are missing; exits 1 when Core would
// refuse the package.
import { join } from "node:path";
import { ignoredFields, parseManifest } from "./manifest.ts";

const folder = process.argv[2];
if (folder === undefined) {
  console.error("usage: bun packages/plugin-contract/validate.ts <plugin folder>");
  process.exit(2);
}
const raw: unknown = await Bun.file(join(folder, "manifest.json"))
  .json()
  .catch((error: unknown) => ({ unreadable: String(error) }));
const manifest = parseManifest(raw);
for (const field of ignoredFields(raw)) console.warn(`ignored: "${field}" is not a manifest field Core reads`);
if ("refused" in manifest) {
  console.error(`refused: ${manifest.refused}: ${manifest.why}`);
  process.exit(1);
}
const missing = [];
for (const file of [manifest.backend, manifest.ui])
  if (!(await Bun.file(join(folder, file)).exists())) missing.push(file);
for (const file of missing) console.error(`refused: ${file} is named in the manifest but missing`);
if (missing.length > 0) process.exit(1);
console.log(`ok: ${manifest.name} ${manifest.version}, ${manifest.operations.length} operations`);
