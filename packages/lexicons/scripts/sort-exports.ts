// `lex build` writes the exports of each namespace file in the order the file system lists the schemas, which differs
// between machines. Sorting the lines of the files that hold nothing but exports makes the committed output the same
// everywhere.
import { Glob } from "bun";
import { join } from "node:path";

const target = (line: string) => line.slice(line.indexOf("from"));
const out = join(import.meta.dirname, "..", "src", "generated");
for await (const name of new Glob("**/*.ts").scan(out)) {
  const path = join(out, name);
  const lines = (await Bun.file(path).text()).split("\n");
  const start = lines.findIndex((line) => line.startsWith("export "));
  const body = lines.slice(start).filter((line) => line !== "");
  if (start < 0 || !body.every((line) => /^export \* (as \w+ )?from '[^']+'$/.test(line))) continue;
  await Bun.write(
    path,
    [...lines.slice(0, start), ...body.toSorted((a, b) => (target(a) < target(b) ? -1 : 1)), ""].join("\n"),
  );
}
