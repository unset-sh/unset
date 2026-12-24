// .github/scripts/stack-tests.sh with a `bun` that only prints an end: the script passes when every file in the
// folders of deploy/test it was given ran and no test was skipped, and never otherwise.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = join(import.meta.dirname, "..");
const bin = mkdtempSync(join(tmpdir(), "stack-tests-"));
writeFileSync(join(bin, "bun"), '#!/bin/sh\nprintf "%s stack=%s\\n%s\\n" "$*" "$HEALTH_STACK" "$OUT"\nexit "$CODE"\n', {
  mode: 0o755,
});
afterAll(() => {
  rmSync(bin, { recursive: true, force: true });
});

const IMAGE = { HEALTH_API_IMAGE: "api:tested" };
const count = (folders: string) =>
  [...new Bun.Glob(`deploy/test/${folders}/**/*.test.ts`).scanSync({ cwd: repo })].length;
const files = count("{edge,image-worker}");
function run(out: string, code = 0, env: Record<string, string> = IMAGE, folders = ["edge image-worker"]) {
  const done = Bun.spawnSync(["bash", ".github/scripts/stack-tests.sh", ...folders], {
    cwd: repo,
    env: { PATH: `${bin}:${process.env["PATH"]}`, OUT: out, CODE: String(code), ...env },
    stderr: "pipe",
  });
  return { code: done.exitCode, out: done.stdout.toString() };
}
const ran = (many: number) => `Ran 60 tests across ${many} file${many === 1 ? "" : "s"}. [9.00s]`;

test("passes when every file ran and nothing was skipped", () => {
  const done = run(` 60 pass\n 0 fail\n${ran(files)}`);
  expect(done.code).toBe(0);
  expect(done.out).toContain("test ./deploy/test/edge ./deploy/test/image-worker --timeout 900000 stack=1\n");
});

test("takes a folder with one file", () => {
  expect(count("atproto")).toBe(1);
  expect(run(` 60 pass\n${ran(1)}`, 0, IMAGE, ["atproto"]).code).toBe(0);
});

test.each([
  ["a skipped test", ` 59 pass\n 1 skip\n 0 fail\n${ran(files)}`, 0],
  ["a test still to write", ` 59 pass\n 1 todo\n 0 fail\n${ran(files)}`, 0],
  ["a file that did not run", ` 50 pass\n 0 fail\n${ran(files - 1)}`, 0],
  ["no end at all", "", 0],
  ["a failed test", ` 59 pass\n 1 fail\n${ran(files)}`, 1],
])("fails for %s", (_, out, code) => {
  expect(run(out, code).code).not.toBe(0);
});

test.each([
  ["no API image", {}, ["edge image-worker"]],
  ["no folder", IMAGE, []],
  ["an empty folder name", IMAGE, [""]],
])("fails when it is given %s, before any test", (_, env, folders) => {
  const done = run(` 60 pass\n${ran(files)}`, 0, env, folders);
  expect(done.code).not.toBe(0);
  expect(done.out).toBe("");
});
