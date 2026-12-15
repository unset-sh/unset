// .github/scripts/require-full-stack-green.sh against recorded GitHub API answers, through a stub gh on PATH.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".github", "scripts", "require-full-stack-green.sh");
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

type Run = { head_sha: string; status: string; conclusion: string | null; created_at: string; head_branch?: string };

const run = (overrides: Partial<Run>): Run & { html_url: string } => ({
  head_sha: SHA,
  head_branch: "staging",
  status: "completed",
  conclusion: "success",
  created_at: "2026-12-14T10:00:00Z",
  html_url: "https://github.com/unset-sh/unset/actions/runs/1",
  ...overrides,
});

let bin: string;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "stub-gh-"));
  writeFileSync(join(bin, "gh"), '#!/bin/sh\necho "$*" > "$STUB_GH_ARGS"\ncat "$STUB_GH_ANSWER"\n');
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

const gate = async (runs: readonly Run[], sha = SHA) => {
  const answer = join(bin, "answer.json");
  const args = join(bin, "args.txt");
  writeFileSync(answer, JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
  writeFileSync(args, "");
  const child = Bun.spawn(["bash", script, sha], {
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, STUB_GH_ANSWER: answer, STUB_GH_ARGS: args },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return { code, out, asked: await Bun.file(args).text() };
};

describe("require-full-stack-green.sh", () => {
  test("a green run for the commit passes, asking only for that commit's staging runs", async () => {
    const { code, out, asked } = await gate([run({})]);
    expect(code).toBe(0);
    expect(out).toContain(`full-stack passed for ${SHA}`);
    expect(asked).toContain("actions/workflows/full-stack.yml/runs?branch=staging&head_sha=" + SHA);
  });

  test("a red newest run fails, even after an older green one", async () => {
    const { code, out } = await gate([
      run({ conclusion: "failure", created_at: "2026-12-14T12:00:00Z" }),
      run({ created_at: "2026-12-14T09:00:00Z" }),
    ]);
    expect(code).toBe(1);
    expect(out).toContain("::error::");
    expect(out).toContain("concluded failure");
  });

  test("a cancelled newest run fails", async () => {
    const { code, out } = await gate([run({ conclusion: "cancelled" })]);
    expect(code).toBe(1);
    expect(out).toContain("concluded cancelled");
  });

  test("no run fails", async () => {
    const { code, out } = await gate([]);
    expect(code).toBe(1);
    expect(out).toContain(`No full-stack run on staging for ${SHA}`);
  });

  test("a run still going fails, even after an older green one", async () => {
    const { code, out } = await gate([
      run({ created_at: "2026-12-14T09:00:00Z" }),
      run({ status: "in_progress", conclusion: null, created_at: "2026-12-14T12:00:00Z" }),
    ]);
    expect(code).toBe(1);
    expect(out).toContain("still in_progress");
  });

  test("a green run on another commit or branch does not count", async () => {
    expect((await gate([run({ head_sha: OTHER })])).code).toBe(1);
    expect((await gate([run({ head_branch: "claude/other" })])).code).toBe(1);
  });

  test("anything but a full 40-character commit is refused before asking GitHub", async () => {
    const { code, asked } = await gate([run({})], "main");
    expect(code).toBe(1);
    expect(asked).toBe("");
  });
});
