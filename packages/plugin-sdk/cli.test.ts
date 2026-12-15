import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hello = join(import.meta.dir, "../../apps/plugin-hello");
let scratch = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "unset-plugin-"));
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

const unsetPlugin = async (...args: string[]) => {
  const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
};

test("validate accepts a good plugin", async () => {
  const result = await unsetPlugin("validate", hello);
  expect(result.code).toBe(0);
  expect(result.stdout).toStartWith("ok: ");
});

test("validate refuses a bad manifest", async () => {
  const folder = join(scratch, "bad");
  await cp(hello, folder, { recursive: true, filter: (path) => !path.includes("node_modules") });
  await writeFile(join(folder, "manifest.json"), "{}");
  const result = await unsetPlugin("validate", folder);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("refused:");
});

test("an unknown command prints usage", async () => {
  const result = await unsetPlugin("deploy", hello);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("usage: unset-plugin validate");
});
