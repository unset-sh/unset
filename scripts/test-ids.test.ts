import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collected, compare, type Collected } from "./test-ids.ts";

const at = (file: string, name: string, skipped = false): Collected => ({ file, name, skipped });

test("reads the report this Bun writes, describe blocks, escapes and skips included", () => {
  const folder = mkdtempSync(join(tmpdir(), "test-ids-"));
  try {
    writeFileSync(
      join(folder, "planted.test.ts"),
      `import { describe, test } from "bun:test";
       describe('a "group" & <more>', () => { test("runs", () => {}); test.skip("waits", () => {}); });
       test("alone", () => {});`,
    );
    const run = Bun.spawnSync(
      [process.execPath, "test", "--reporter=junit", "--reporter-outfile=report.xml", "./planted.test.ts"],
      { cwd: folder },
    );
    expect(run.exitCode).toBe(0);
    const found = [...collected(readFileSync(join(folder, "report.xml"), "utf8"))];
    expect(found.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
      at("planted.test.ts", 'a "group" & <more> > runs'),
      at("planted.test.ts", 'a "group" & <more> > waits', true),
      at("planted.test.ts", "alone"),
    ]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("reads a Vitest report, whose class name is the file", () => {
  const report = `<testsuites><testsuite name="src/a.test.ts">
    <testcase classname="src/a.test.ts" name="group &gt; runs" time="0.1">
    </testcase>
    <testcase classname="src/a.test.ts" name="waits" time="0"><skipped/></testcase>
  </testsuite></testsuites>`;
  expect(collected(report)).toEqual([at("src/a.test.ts", "group > runs"), at("src/a.test.ts", "waits", true)]);
});

test("a report that names no test is refused, so a run that never started is not read as one with nothing lost", () => {
  expect(() => collected("<testsuites></testsuites>")).toThrow("names no test");
});

const NOTHING = { lost: [], skipped: [], duplicated: [], ambiguous: [], moved: [], added: [] };

test("a test in another file has moved; one of no name now is lost, and a new one is added", () => {
  const before = [at("a.test.ts", "one"), at("a.test.ts", "two"), at("a.test.ts", "three")];
  const after = [at("a.test.ts", "one"), at("b.test.ts", "two"), at("b.test.ts", "four")];
  expect(compare(before, after)).toEqual({
    ...NOTHING,
    lost: ["a.test.ts: three"],
    moved: ["a.test.ts: two -> b.test.ts"],
    added: ["b.test.ts: four"],
  });
});

test("a test that is skipped now is said, moved or not, and one skipped all along is not", () => {
  const before = [at("a.test.ts", "one"), at("a.test.ts", "two"), at("a.test.ts", "waits", true)];
  const after = [at("a.test.ts", "one", true), at("b.test.ts", "two", true), at("a.test.ts", "waits", true)];
  expect(compare(before, after)).toEqual({
    ...NOTHING,
    skipped: ["a.test.ts: one", "b.test.ts: two"],
    moved: ["a.test.ts: two -> b.test.ts"],
  });
});

test("two tests of one name need two afterwards", () => {
  const twice = [at("a.test.ts", "same"), at("b.test.ts", "same")];
  expect(compare(twice, [at("b.test.ts", "same")])).toEqual({ ...NOTHING, lost: ["a.test.ts: same"] });
});

test("a second copy where the name already was does not stand in for a lost test", () => {
  const before = [at("a.test.ts", "validates ownership"), at("b.test.ts", "validates ownership")];
  const after = [at("b.test.ts", "validates ownership"), at("b.test.ts", "validates ownership")];
  expect(compare(before, after)).toEqual({
    ...NOTHING,
    lost: ["a.test.ts: validates ownership"],
    duplicated: ["b.test.ts: validates ownership (2 times)"],
  });
});

test("a new duplicate is said, one that was there before is not, and skipping one of two is", () => {
  const twice = [at("a.test.ts", "same"), at("a.test.ts", "same")];
  expect(compare([at("a.test.ts", "same")], twice)).toEqual({
    ...NOTHING,
    duplicated: ["a.test.ts: same (2 times)"],
  });
  expect(compare(twice, twice)).toEqual(NOTHING);
  expect(compare(twice, [at("a.test.ts", "same"), at("a.test.ts", "same", true)])).toEqual({
    ...NOTHING,
    skipped: ["a.test.ts: same"],
  });
});

test("a move is accepted only from one file to one file", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((file) => at(`${file}.test.ts`, "same"));
  if (!a || !b || !c || !d) throw new Error("four files");
  expect(compare([a, b], [c, d])).toEqual({
    ...NOTHING,
    ambiguous: ["a.test.ts: same -> c.test.ts or d.test.ts", "b.test.ts: same -> c.test.ts or d.test.ts"],
  });
  expect(compare([a], [c, d])).toEqual({ ...NOTHING, ambiguous: ["a.test.ts: same -> c.test.ts or d.test.ts"] });
});
