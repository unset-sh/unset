// Compares every lexicon under packages/lexicons/lexicons/ with the published shapes in lexicon-compat.baseline.json and fails on a
// change the atproto Lexicon evolution rules forbid (https://atproto.com/specs/lexicon): a removed lexicon, def or
// field, a field made required, a changed type, ref or format, any changed size or length limit, or a changed closed
// set (enum, closed union, blob accept). New optional fields, defs, lexicons and open-union refs pass. `--update` rewrites the shapes once every breaking change
// has an entry with a reason in the baseline's `accepted` list.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const BASELINE_NAME = "lexicon-compat.baseline.json";

type Node = Record<string, unknown>;

export type Kind =
  | "removed-lexicon"
  | "removed-def"
  | "removed-field"
  | "made-required"
  | "changed-type"
  | "changed-limit"
  | "changed-values";

export type Break = { readonly nsid: string; readonly path: string; readonly kind: Kind; readonly detail: string };

export type Accepted = Break & { readonly reason: string };

export type Baseline = { readonly accepted: readonly Accepted[]; readonly lexicons: Readonly<Record<string, Node>> };

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const sorted = (value: unknown): string => (Array.isArray(value) ? value.map(String).sort().join(",") : "");

const LIMITS = [
  "maxLength",
  "maxGraphemes",
  "maximum",
  "maxSize",
  "maxItems",
  "minLength",
  "minGraphemes",
  "minimum",
  "minItems",
] as const;
const FIXED = ["ref", "format", "const", "encoding", "key"] as const;
const CHILDREN = ["record", "parameters", "input", "output", "message", "schema", "items"] as const;

function compareNode(
  before: Node,
  after: Node,
  path: string,
  found: (kind: Kind, path: string, detail: string) => void,
) {
  if (before.type !== after.type) {
    found("changed-type", path, `${String(before.type)} became ${String(after.type)}`);
    return;
  }
  for (const key of FIXED) {
    if (before[key] !== after[key])
      found("changed-type", path, `${key} ${String(before[key])} became ${String(after[key])}`);
  }
  for (const key of LIMITS) {
    if (before[key] !== after[key]) {
      found(
        "changed-limit",
        path,
        `${key} ${JSON.stringify(before[key] ?? "none")} became ${JSON.stringify(after[key] ?? "none")}`,
      );
    }
  }
  if (sorted(before.enum) !== sorted(after.enum)) {
    found("changed-values", path, `enum ${sorted(before.enum) || "none"} became ${sorted(after.enum) || "none"}`);
  }
  if (before.type === "union" && (before.closed === true || after.closed === true)) {
    if (before.closed !== after.closed || sorted(before.refs) !== sorted(after.refs)) {
      found("changed-values", path, "closed union changed");
    }
  }
  if (sorted(before.accept) !== sorted(after.accept)) {
    found("changed-limit", path, `accept ${sorted(before.accept) || "any"} became ${sorted(after.accept) || "any"}`);
  }
  if (before.nullable !== undefined) {
    const kept = new Set(strings(after.nullable));
    for (const field of strings(before.nullable)) {
      if (!kept.has(field)) found("changed-limit", `${path}.${field}`, "no longer nullable");
    }
  }
  const required = new Set(strings(before.required));
  for (const field of strings(after.required)) {
    if (!required.has(field)) found("made-required", `${path}.${field}`, "required now");
  }
  if (isNode(before.properties)) {
    const now = isNode(after.properties) ? after.properties : {};
    for (const [field, schema] of Object.entries(before.properties)) {
      const next = now[field];
      if (!isNode(next)) found("removed-field", `${path}.${field}`, "removed");
      else if (isNode(schema)) compareNode(schema, next, `${path}.${field}`, found);
    }
  }
  for (const key of CHILDREN) {
    const was = before[key];
    const now = after[key];
    if (!isNode(was)) continue;
    if (!isNode(now)) found("removed-field", `${path}.${key}`, "removed");
    else compareNode(was, now, `${path}.${key}`, found);
  }
}

/** The breaking changes from `before` to `after`, both maps of NSID to lexicon document. */
export function breakingChanges(
  before: Readonly<Record<string, Node>>,
  after: Readonly<Record<string, Node>>,
): Break[] {
  const breaks: Break[] = [];
  for (const [nsid, doc] of Object.entries(before)) {
    const next = after[nsid];
    const found = (kind: Kind, path: string, detail: string) => breaks.push({ nsid, path, kind, detail });
    if (next === undefined) {
      found("removed-lexicon", nsid, "removed");
      continue;
    }
    const defs = isNode(doc.defs) ? doc.defs : {};
    const nextDefs = isNode(next.defs) ? next.defs : {};
    for (const [name, def] of Object.entries(defs)) {
      const path = `${nsid}#${name}`;
      const nextDef = nextDefs[name];
      if (!isNode(nextDef)) found("removed-def", path, "removed");
      else if (isNode(def)) compareNode(def, nextDef, path, found);
    }
  }
  return breaks;
}

const sameBreak = (a: Break, b: Break) => a.nsid === b.nsid && a.path === b.path && a.kind === b.kind;

/** The breaking changes no `accepted` entry names. */
export const unaccepted = (breaks: readonly Break[], accepted: readonly Accepted[]): Break[] =>
  breaks.filter((b) => !accepted.some((a) => sameBreak(a, b)));

export function loadBaseline(text: string): Baseline {
  const parsed: unknown = JSON.parse(text);
  if (!isNode(parsed) || !Array.isArray(parsed.accepted) || !isNode(parsed.lexicons)) {
    throw new Error(`${BASELINE_NAME} needs an accepted array and a lexicons object`);
  }
  for (const entry of parsed.accepted) {
    if (!isNode(entry) || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      throw new Error(`${BASELINE_NAME}: every accepted entry needs a reason`);
    }
  }
  return parsed as Baseline;
}

/** Every lexicon document under `dir`, by its id. */
export function readLexicons(dir: string): Record<string, Node> {
  const lexicons: Record<string, Node> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".json")) {
        const doc: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!isNode(doc) || typeof doc.id !== "string") throw new Error(`${relative(dir, path)} has no id`);
        lexicons[doc.id] = doc;
      }
    }
  };
  walk(dir);
  return Object.fromEntries(Object.entries(lexicons).sort(([a], [b]) => a.localeCompare(b)));
}

const describe = (b: Break) => `${b.kind} ${b.path}: ${b.detail}`;

export function run(root: string, update: boolean, report = (line: string) => process.stderr.write(line)): number {
  const baselineFile = join(root, "scripts", BASELINE_NAME);
  const baseline = loadBaseline(readFileSync(baselineFile, "utf8"));
  const current = readLexicons(join(root, "packages", "lexicons", "lexicons"));
  const open = unaccepted(breakingChanges(baseline.lexicons, current), baseline.accepted);
  if (open.length > 0) {
    for (const b of open) report(`::error::Breaking lexicon change ${describe(b)}\n`);
    report(
      `A breaking change needs a new NSID, or an entry in scripts/${BASELINE_NAME} accepted with nsid, path, kind, detail and reason.\n`,
    );
    return 1;
  }
  if (update) {
    writeFileSync(baselineFile, JSON.stringify({ accepted: baseline.accepted, lexicons: current }));
    Bun.spawnSync(["bun", "fmt", baselineFile], { cwd: root, stdout: "ignore" });
  }
  return 0;
}

if (import.meta.main) {
  process.exit(run(join(import.meta.dir, ".."), process.argv.includes("--update")));
}
