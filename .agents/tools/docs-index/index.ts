// Fill the local docs index from libraries.json with the pinned docs-mcp-server CLI.
// docs-mcp-server indexes one library per `scrape` call and has no batch manifest, so this
// script only loops over our list. Chunking, keyword search, embeddings and storage are the
// tool's own (https://github.com/arabold/docs-mcp-server/tree/v3.5.0/docs).
//
//   bun .agents/tools/docs-index/index.ts            index new libraries and changed pins
//   bun .agents/tools/docs-index/index.ts --refresh  also re-index the ones already there
//   bun .agents/tools/docs-index/index.ts svelte bun only these libraries

import { spawnSync } from "node:child_process";
import { join } from "node:path";

type Library = {
  name: string;
  version?: string;
  repo: string;
  ref: string;
  path: string;
  include: string[];
  exclude?: string[];
};

const root = join(import.meta.dir, "../../..");
const libraries: Library[] = await Bun.file(join(import.meta.dir, "libraries.json")).json();
const fullCommit = /^[0-9a-f]{40}$/;

const args = Bun.argv.slice(2);
const refresh = args.includes("--refresh");
const only = args.filter((arg) => !arg.startsWith("--"));

function cli(...command: string[]) {
  const result = spawnSync("python3", [".agents/tools/run.py", "docs-index-cli", ...command], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.status !== 0) throw new Error(`docs-index-cli ${command[0]} failed (exit ${result.status})`);
  return result.stdout;
}

// Third-party docs come from a full commit, like every other cross-repository pin. Our own
// repository may follow a branch, so the index picks up our rules and docs on each refresh.
for (const library of libraries) {
  if (!library.repo.startsWith("unset-sh/") && !fullCommit.test(library.ref)) {
    throw new Error(`${library.name}: ref must be a full commit, not "${library.ref}"`);
  }
}

const unknown = only.filter((name) => !libraries.some((library) => library.name === name));
if (unknown.length > 0) throw new Error(`Not in libraries.json: ${unknown.join(", ")}`);

type Indexed = { name: string; versions: { version: string; sourceUrl?: string | null }[] };
const indexed: Indexed[] = JSON.parse(cli("list"));
const sourceOf = (library: Library) =>
  indexed.find((entry) => entry.name === library.name)?.versions.find((v) => v.version === (library.version ?? ""))
    ?.sourceUrl;

for (const library of libraries) {
  if (only.length > 0 && !only.includes(library.name)) continue;
  const version = library.version ? ["--version", library.version] : [];
  const patterns = [
    ...library.include.flatMap((pattern) => ["--include-pattern", pattern]),
    ...(library.exclude ?? []).flatMap((pattern) => ["--exclude-pattern", pattern]),
  ];
  const url = `https://github.com/${library.repo}/tree/${library.ref}${library.path ? `/${library.path}` : ""}`;
  const source = sourceOf(library);
  if (source !== url) {
    // New library, or libraries.json now names another commit or folder: index it afresh.
    console.error(`Indexing ${library.name} ${library.version ?? ""} from ${url}`);
    cli("scrape", library.name, url, ...version, ...patterns, ...(source ? ["--replace"] : []));
  } else if (refresh) {
    console.error(`Refreshing ${library.name} ${library.version ?? ""}`);
    cli("refresh", library.name, ...version);
  }
}
