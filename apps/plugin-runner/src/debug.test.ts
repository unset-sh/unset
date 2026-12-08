// What a plugin developer sees from the runner (workerd.ts): with `debug`, a failed run's error and the plugin's console
// output reach the report; without it, neither does. A temporary directory with a long path still starts workerd.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkerdRunner } from "./workerd.ts";

const backend = await Bun.file(join(import.meta.dirname, "fixtures/noisy/backend.js")).text();
const long = await mkdtemp(join(tmpdir(), `${"x".repeat(60)}-`));
afterAll(() => rm(long, { recursive: true, force: true }));

const runWith = async (debug: boolean) => {
  const lines: string[] = [];
  const runner = await createWorkerdRunner({ debug, report: (line) => lines.push(line), tmp: long });
  const outcome = await runner.run({
    plugin: "noisy",
    backend,
    input: {},
    timeoutMs: 5_000,
    onCall: () => Promise.resolve({ ok: false, error: "undeclared" }),
  });
  await Bun.sleep(200);
  await runner.close();
  return { outcome, report: lines.join("\n") };
};

test("with debug, a failed run reports its error and the plugin's console output", async () => {
  const { outcome, report } = await runWith(true);
  expect(outcome).toEqual({ ok: false, error: "failed" });
  expect(report).toContain("noisy: broke on purpose");
  expect(report).toContain("noisy: about to fail");
});

test("without debug, the outcome is the same and nothing the plugin said is reported", async () => {
  const { outcome, report } = await runWith(false);
  expect(outcome).toEqual({ ok: false, error: "failed" });
  expect(report).not.toContain("noisy");
});
