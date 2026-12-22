// scripts/mutation-score.ts, which weekly.yml runs on Stryker's JSON report after each mutation run.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "mutation-score.ts");
const dir = mkdtempSync(join(tmpdir(), "mutation-score-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const report = (...statuses: readonly string[]): string =>
  JSON.stringify({ schemaVersion: "1.0", files: { "a.ts": { mutants: statuses.map((status) => ({ status })) } } });

const score = async (content: string | null) => {
  const path = join(dir, `${crypto.randomUUID()}.json`);
  if (content !== null) writeFileSync(path, content);
  const child = Bun.spawn(["bun", script, path, "a folder"], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
};

describe("mutation-score.ts", () => {
  test("prints the score over killed, timed out, surviving and uncovered mutants", async () => {
    const statuses = ["Killed", "Killed", "Timeout", "Survived", "NoCoverage", "Ignored", "CompileError"];
    const { code, out } = await score(report(...statuses));
    expect(code).toBe(0);
    expect(out).toBe("## Mutation score, a folder\n\n60.00% (3 of 5 mutants detected; 4 executed against the tests)\n");
  });

  test.each([
    ["no mutants", []],
    ["only mutants that never ran", ["NoCoverage", "Ignored", "CompileError", "RuntimeError", "Pending"]],
  ])("fails on a report with %s", async (_, statuses) => {
    const { code, out, err } = await score(report(...statuses));
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("no mutant ran against the tests");
  });

  test("fails with what to look at when Stryker wrote no report", async () => {
    const { code, err } = await score(null);
    expect(code).toBe(1);
    expect(err).toContain("No mutation report");
    expect(err).toContain("Stryker's output");
  });

  test.each(["not json", "{}", '{"files":{"a.ts":{}}}'])("fails on an unreadable report %p", async (content) => {
    const { code, out } = await score(content);
    expect(code).not.toBe(0);
    expect(out).toBe("");
  });
});
