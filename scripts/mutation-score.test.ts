// scripts/mutation-score.ts, which weekly.yml runs on Stryker's JSON report after each mutation run, and the commands
// there that run both.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

type Weekly = { jobs: Record<string, { with: { command: string } }> };
const weekly = Bun.YAML.parse(
  readFileSync(join(import.meta.dir, "..", ".github", "workflows", "weekly.yml"), "utf8"),
) as Weekly;

// The command as written, under a shell without errexit, with a stub bun that exits as told.
const step = async (job: string, stryker: number, scored: number) => {
  const bin = mkdtempSync(join(dir, "bin-"));
  const calls = join(bin, "calls");
  writeFileSync(
    join(bin, "bun"),
    `#!/bin/sh\necho "$*" >> "${calls}"\nif [ "$1" = run ]; then exit ${stryker}; fi\nexit ${scored}\n`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  const child = Bun.spawn(["bash", "-c", weekly.jobs[job]?.with.command ?? "exit 99"], {
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, GITHUB_STEP_SUMMARY: join(bin, "summary") },
  });
  return { code: await child.exited, calls: readFileSync(calls, "utf8").split("\n") };
};

describe.each([
  ["mutation-authz", "run mutation --force"],
  ["mutation-api", "run mutation:api --force"],
])("the %s command in weekly.yml", (job, stryker) => {
  test("forces every mutant to run, then scores", async () => {
    const { code, calls } = await step(job, 0, 0);
    expect(code).toBe(0);
    expect(calls[0]).toBe(stryker);
    expect(calls[1]).toStartWith("scripts/mutation-score.ts ");
  });

  test("fails when the score script fails after Stryker passed", async () => {
    expect((await step(job, 0, 1)).code).toBe(1);
  });

  test("keeps Stryker's status when the score script passes", async () => {
    const { code, calls } = await step(job, 3, 0);
    expect(code).toBe(3);
    expect(calls[1]).toStartWith("scripts/mutation-score.ts ");
  });
});
