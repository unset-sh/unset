import { expect, test } from "bun:test";

// The wrapper's own refusals are tested in Python next to it; this runs them with the rest of `bun test`.
test("the read-only fga wrapper refuses everything but offline model commands", () => {
  const run = Bun.spawnSync(["python3", ".agents/tools/fga/read_only_test.py"], { stderr: "pipe", stdout: "pipe" });
  expect(run.stderr.toString() + run.stdout.toString()).toContain("OK");
  expect(run.exitCode).toBe(0);
});

test("the launcher passes extra CLI arguments only as each tool's allow policy permits", () => {
  const run = Bun.spawnSync(["python3", ".agents/tools/run_policy_test.py"], { stderr: "pipe", stdout: "pipe" });
  expect(run.stderr.toString() + run.stdout.toString()).toContain("OK");
  expect(run.exitCode).toBe(0);
});

test("the Impeccable installer writes the engine only when its SHA-256 matches the recorded digest", () => {
  const run = Bun.spawnSync(["python3", ".agents/tools/impeccable/install_test.py"], {
    stderr: "pipe",
    stdout: "pipe",
  });
  expect(run.stderr.toString() + run.stdout.toString()).toContain("OK");
  expect(run.exitCode).toBe(0);
});
