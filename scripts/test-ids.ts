// Which tests a change lost, moved or added: compares the JUnit reports `bun test` and Vitest write before and after it.
// How to make the reports is in docs/testing.md, "Before and after a move".
import { readFileSync } from "node:fs";

export type Collected = { readonly file: string; readonly name: string; readonly skipped: boolean };
export type Changes = {
  /** Ran before, and no test of that name runs now. */
  readonly lost: readonly string[];
  /** Ran before, and is only skipped now. */
  readonly skipped: readonly string[];
  /** The same name, in another file. */
  readonly moved: readonly string[];
  readonly added: readonly string[];
};

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, decimal?: string, hex?: string, name?: string) => {
    if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
    if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
    return ENTITIES[name ?? ""] ?? all;
  });

/** Every test a report names. Bun gives the file apart from the describe blocks; Vitest gives it as the class name. */
export function collected(junit: string): readonly Collected[] {
  const cases = [...junit.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)];
  if (cases.length === 0) throw new Error("the report names no test");
  return cases.map(([, attributes = "", body = ""]) => {
    const of = (key: string) => {
      const value = new RegExp(`(?:^|\\s)${key}="([^"]*)"`).exec(attributes)?.[1];
      return value === undefined ? undefined : decode(value);
    };
    const [group = "", file] = [of("classname"), of("file")];
    const name = of("name") ?? "";
    return {
      file: file ?? group,
      name: file === undefined || group === "" ? name : `${group} > ${name}`,
      skipped: /<skipped\b/.test(body),
    };
  });
}

const id = ({ file, name }: Collected) => `${file}: ${name}`;

/** Takes one of `from` that `matches` out of the list, so two tests of one name need two on the other side. */
function take(from: Collected[], matches: (test: Collected) => boolean): Collected | undefined {
  const at = from.findIndex(matches);
  return at === -1 ? undefined : from.splice(at, 1)[0];
}

export function compare(before: readonly Collected[], after: readonly Collected[]): Changes {
  const left = [...after];
  const [lost, skipped, moved]: [string[], string[], string[]] = [[], [], []];
  // Tests still in their own file are matched first, so one that moved never takes another file's namesake.
  const gone = before.filter((test) => {
    const same = take(
      left,
      (each) => each.file === test.file && each.name === test.name && each.skipped <= test.skipped,
    );
    return same === undefined;
  });
  for (const test of gone) {
    const now =
      take(left, (each) => each.name === test.name && !each.skipped) ?? take(left, (each) => each.name === test.name);
    if (now === undefined) lost.push(id(test));
    else if (now.skipped && !test.skipped) skipped.push(id(now));
    else moved.push(`${id(test)} -> ${now.file}`);
  }
  return { lost, skipped, moved, added: left.map(id) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const split = args.indexOf("--");
  if (split < 1 || split === args.length - 1) {
    process.stderr.write("usage: bun scripts/test-ids.ts <before.xml>... -- <after.xml>...\n");
    process.exit(2);
  }
  const read = (paths: readonly string[]) => paths.flatMap((path) => collected(readFileSync(path, "utf8")));
  const [before, after] = [read(args.slice(0, split)), read(args.slice(split + 1))];
  const changes = compare(before, after);
  process.stdout.write(`${before.length} tests before, ${after.length} after\n`);
  for (const [kind, ids] of Object.entries(changes)) {
    process.stdout.write(
      `\n${kind}: ${ids.length}\n${ids
        .toSorted()
        .map((each) => `  ${each}\n`)
        .join("")}`,
    );
  }
  process.exit(changes.lost.length + changes.skipped.length > 0 ? 1 : 0);
}
