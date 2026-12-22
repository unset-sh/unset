// `bun run generate` as a clean checkout runs it: on a copy of the tracked files, with nothing generated yet. The
// builder writes in the order the file system lists the schemas, so one copy lists every folder backwards.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE = join(import.meta.dirname, "..");
const TRACKED = ["lexicons", "lexicons.json", "package.json", "scripts", "src", "tsconfig.types.json"];
/** `lex` runs on Node where there is one and on Bun where there is not; both take this before the program. */
const BACKWARDS = `
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
const readdir = fs.readdir;
fs.readdir = async (...args) => (await readdir(...args)).sort((a, b) => (String(a.name ?? a) < String(b.name ?? b) ? 1 : -1));
syncBuiltinESMExports();
`;

const forwards = mkdtempSync(join(PACKAGE, ".check-"));
const backwards = mkdtempSync(join(PACKAGE, ".check-"));

function checkOut(root: string): void {
  const generated = join(PACKAGE, "src", "gen");
  for (const path of TRACKED)
    cpSync(join(PACKAGE, path), join(root, path), { recursive: true, filter: (source) => source !== generated });
}

function generate(root: string, env: Record<string, string> = {}): void {
  const { exitCode, stderr } = Bun.spawnSync(["bun", "run", "generate"], { cwd: root, env: { ...Bun.env, ...env } });
  if (exitCode !== 0) throw new Error(stderr.toString());
}

/** Every generated file under `root`, by its path. */
const output = (root: string): Record<string, string> =>
  Object.fromEntries(
    ["src/gen", "types"]
      .flatMap((folder) =>
        readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).map((path) => join(folder, path)),
      )
      .filter((path) => statSync(join(root, path)).isFile())
      .toSorted()
      .map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );

beforeAll(() => {
  checkOut(forwards);
  generate(forwards);
  checkOut(backwards);
  const preload = join(backwards, "backwards.mjs");
  writeFileSync(preload, BACKWARDS);
  generate(backwards, { NODE_OPTIONS: `--import=${preload}`, BUN_OPTIONS: `--preload=${preload}` });
}, 60_000);

afterAll(() => {
  rmSync(forwards, { recursive: true, force: true });
  rmSync(backwards, { recursive: true, force: true });
});

test("a clean checkout generates the same bytes whatever order its folders are listed in", () => {
  const made = output(forwards);
  expect(Object.keys(made)).toContain("src/gen/sh/unset/actor/profile.defs.ts");
  expect(Object.keys(made)).toContain("types/atproto.d.ts");
  expect(output(backwards)).toEqual(made);
});

test("generating again changes nothing, and removes what no schema makes", () => {
  const first = output(forwards);
  writeFileSync(join(forwards, "src/gen/sh/unset/left-over.ts"), "export {};\n");
  generate(forwards);
  expect(output(forwards)).toEqual(first);
}, 60_000);
