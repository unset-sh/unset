// Which tests a change lost, moved, doubled or added: compares the JUnit reports `bun test` and Vitest write before and
// after it. How to make the reports is in docs/testing.md, "Before and after a move".
import { readFileSync } from "node:fs";

export type Collected = { readonly file: string; readonly name: string; readonly skipped: boolean };
export type Changes = {
  /** Ran before, and no new test has its name. */
  readonly lost: readonly string[];
  /** Ran before, and is only skipped now. */
  readonly skipped: readonly string[];
  /** One file and name on more tests than before, where a lost test can hide. */
  readonly duplicated: readonly string[];
  /** Gone from one place, with a new test of its name that cannot be told to be the same one. */
  readonly ambiguous: readonly string[];
  /** The same name in one other file, which had no such test before. */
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

type Tests = { readonly file: string; readonly name: string; readonly count: number; readonly ran: number };
const id = ({ file, name }: Pick<Tests, "file" | "name">) => `${file}: ${name}`;

/** The tests of each file and name: how many there are, and how many of them ran. */
function counted(all: readonly Collected[]): ReadonlyMap<string, Tests> {
  const found = new Map<string, Tests>();
  for (const test of all) {
    const { count, ran } = found.get(id(test)) ?? { count: 0, ran: 0 };
    found.set(id(test), { file: test.file, name: test.name, count: count + 1, ran: ran + (test.skipped ? 0 : 1) });
  }
  return found;
}

const times = (label: string, count: number) => (count === 1 ? label : `${label} (${count} times)`);

export function compare(before: readonly Collected[], after: readonly Collected[]): Changes {
  const [old, now] = [counted(before), counted(after)];
  const lost: string[] = [];
  const skipped: string[] = [];
  const duplicated: string[] = [];
  const ambiguous: string[] = [];
  const moved: string[] = [];
  const added: string[] = [];
  const fresh = [...now.values()].filter((test) => !old.has(id(test)));
  const gone = [...old.values()].flatMap((test) => {
    const left = now.get(id(test))?.count ?? 0;
    return left < test.count ? [{ ...test, count: test.count - left }] : [];
  });

  for (const test of now.values()) {
    const was = old.get(id(test));
    if (test.count > Math.max(1, was?.count ?? 0)) duplicated.push(times(id(test), test.count));
    const unrun = Math.min(was?.ran ?? 0, test.count) - test.ran;
    if (unrun > 0) skipped.push(times(id(test), unrun));
  }

  const placed = new Set<string>();
  for (const test of gone) {
    const sources = gone.filter((each) => each.name === test.name);
    const targets = fresh.filter((each) => each.name === test.name);
    const [target] = targets;
    if (target === undefined) {
      lost.push(times(id(test), test.count));
      continue;
    }
    for (const each of targets) placed.add(id(each));
    if (sources.length > 1 || targets.length > 1 || target.count !== test.count) {
      ambiguous.push(
        `${times(id(test), test.count)} -> ${targets.map((each) => times(each.file, each.count)).join(" or ")}`,
      );
      continue;
    }
    moved.push(`${times(id(test), test.count)} -> ${target.file}`);
    const unrun = Math.min(test.ran, test.count) - target.ran;
    if (unrun > 0) skipped.push(times(id(target), unrun));
  }
  for (const test of fresh) if (!placed.has(id(test))) added.push(times(id(test), test.count));
  return { lost, skipped, duplicated, ambiguous, moved, added };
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
  const { lost, skipped, duplicated, ambiguous } = changes;
  process.exit([lost, skipped, duplicated, ambiguous].some((ids) => ids.length > 0) ? 1 : 0);
}
