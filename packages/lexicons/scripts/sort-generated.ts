// `lex build` (@atproto/lex-builder 0.1.26) reads the schemas in the order the file system lists them, which differs
// between machines, and writes the exports of a namespace file and the imports of a schema file in that order. Sorting
// both makes the output the same everywhere (generate.test.ts).
import { Glob } from "bun";
import { join } from "node:path";

/** One generated import or export of a whole module; `export * as 'private'` quotes a reserved word. */
const MODULE_LINE = /^(?:import|export) \* (?:as (?:[\w$]+|'\w+') )?from '([^']+)'$/;
const target = (line: string) => MODULE_LINE.exec(line)?.[1] ?? "";

const out = join(import.meta.dirname, "..", "src", "gen");
for await (const name of new Glob("**/*.ts").scan(out)) {
  const path = join(out, name);
  const lines = (await Bun.file(path).text()).split("\n");
  const places = lines.flatMap((line, at) => (MODULE_LINE.test(line) ? [at] : []));
  const sorted = places.map((at) => lines[at] ?? "").toSorted((a, b) => (target(a) < target(b) ? -1 : 1));
  for (const [index, at] of places.entries()) lines[at] = sorted[index] ?? "";
  await Bun.write(path, lines.join("\n"));
}
