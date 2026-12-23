import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const LEXICONS = join(ROOT, "packages", "lexicons", "lexicons", "sh", "unset", "plugin");
const PREFIX = "sh.unset.plugin.";
/** What a plugin is and what it stored: neither is a call or an event, so neither is granted. */
const NOT_GRANTED = new Set(["sh.unset.plugin.manifest", "sh.unset.plugin.value"]);
const EVENT_PREFIX = "sh.unset.plugin.event.";

type Main = { readonly type: string; readonly output?: unknown };
type Entry = {
  readonly nsid: string;
  readonly kind: "query" | "procedure" | "event";
  readonly grant: string;
};

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".json") ? [join(dir, entry.name)] : [],
  );

export const grantFor = (nsid: string): string =>
  nsid
    .slice(PREFIX.length)
    .replaceAll(".", "_")
    .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function entries(): Entry[] {
  const found: Entry[] = [];
  for (const file of files(LEXICONS)) {
    const doc = JSON.parse(readFileSync(file, "utf8")) as { id: string; defs: { main: Main } };
    if (NOT_GRANTED.has(doc.id)) continue;
    const { type } = doc.defs.main;
    const kind = doc.id.startsWith(EVENT_PREFIX) ? "event" : type;
    if (kind === "event" && type !== "object") throw new Error(`${doc.id}: an event is an object`);
    if (kind !== "event" && kind !== "query" && kind !== "procedure")
      throw new Error(`${relative(ROOT, file)}: ${type} is neither an operation nor an event`);
    // Every answer to a plugin has a value: a call with nothing to say answers an empty object.
    if (kind !== "event" && doc.defs.main.output === undefined) throw new Error(`${doc.id}: a call has an output`);
    found.push({ nsid: doc.id, kind, grant: grantFor(doc.id) });
  }
  return found.toSorted((a, b) => a.nsid.localeCompare(b.nsid));
}

const ref = (nsid: string) => `lex.${nsid.slice(PREFIX.length)}`;
const type = (nsid: string) => `sh.unset.plugin.${nsid.slice(PREFIX.length)}`;

function inputSchema(entry: Entry): string {
  if (entry.kind === "event") return `${ref(entry.nsid)}.main`;
  return entry.kind === "query" ? `${ref(entry.nsid)}.$params` : `${ref(entry.nsid)}.$input.schema`;
}

function types(entry: Entry): string {
  if (entry.kind === "event") return `{ input: ${type(entry.nsid)}.Main; output: never }`;
  const input = entry.kind === "query" ? `${type(entry.nsid)}.$Params` : `${type(entry.nsid)}.$InputBody`;
  return `{ input: ${input}; output: ${type(entry.nsid)}.$OutputBody }`;
}

function contract(all: readonly Entry[]): string {
  const output = (e: Entry) => (e.kind === "event" ? "" : `, output: ${ref(e.nsid)}.$output.schema`);
  const table = (list: readonly Entry[]) =>
    list.map((e) => `  "${e.nsid}": { grant: "${e.grant}", input: ${inputSchema(e)}${output(e)} },`).join("\n");
  const calls = all.filter((e) => e.kind !== "event");
  const events = all.filter((e) => e.kind === "event");
  return `// Generated from packages/lexicons/lexicons/sh/unset/plugin by packages/plugin-contract/generate.ts. Do not edit.
import { sh } from "@unset-sh/lexicons";

const lex = sh.unset.plugin;

export const CALLS = {
${table(calls)}
} as const;

export const EVENTS = {
${table(events)}
} as const;

export const GRANTS = [${all.map((e) => `"${e.grant}"`).join(", ")}] as const;

export type OperationTypes = {
${all.map((e) => `  "${e.nsid}": ${types(e)};`).join("\n")}
};
`;
}

function model(all: readonly Entry[]): string {
  const relations = all
    .map((e) => `    define granted_${e.grant}: [member]\n    define can_${e.grant}: granted_${e.grant} and enabled`)
    .join("\n");
  return `module plugins

# Generated from packages/lexicons/lexicons/sh/unset/plugin by packages/plugin-contract/generate.ts. Do not edit.
# One member's installation of one plugin, id \`<member DID>/<plugin name>\` (both percent-encoded as DIDs are). Each
# operation and event lexicon gives one grant, named by its NSID after sh.unset.plugin.: a plugin may use it for the
# member only while the installation is enabled and the member granted it.
type installation
  relations
    define enabled: [member]
${relations}
`;
}

const formatted = (path: string, text: string): string => {
  const run = Bun.spawnSync([process.execPath, "fmt", "--stdin-filepath", path], {
    stdin: Buffer.from(text),
    cwd: ROOT,
  });
  if (run.exitCode !== 0) throw new Error(`bun fmt failed on ${relative(ROOT, path)}`);
  return run.stdout.toString();
};

const outputs = (all: readonly Entry[]) => {
  const contractPath = join(ROOT, "packages", "plugin-contract", "generated.ts");
  return [
    { path: contractPath, text: formatted(contractPath, contract(all)) },
    { path: join(ROOT, "packages", "authz", "model", "plugins.fga"), text: model(all) },
  ];
};

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const stale: string[] = [];
  for (const { path, text } of outputs(entries())) {
    const current = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (current === text) continue;
    if (check) stale.push(relative(ROOT, path));
    else writeFileSync(path, text);
  }
  if (stale.length > 0) {
    process.stderr.write(`stale, run bun packages/plugin-contract/generate.ts: ${stale.join(", ")}\n`);
    process.exit(1);
  }
}
