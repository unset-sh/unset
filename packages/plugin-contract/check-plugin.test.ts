import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPlugin } from "./check-plugin.ts";

const hello = join(import.meta.dir, "../../apps/plugin-hello");
let scratch = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "check-plugin-"));
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

const copy = async (name: string) => {
  const folder = join(scratch, name);
  await cp(hello, folder, { recursive: true, filter: (path) => !path.includes("node_modules") });
  return folder;
};

test("accepts the sample plugin", async () => {
  const result = await checkPlugin(hello);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.summary).toContain("2.2.0");
});

test("refuses a folder without a manifest", async () => {
  const result = await checkPlugin(join(scratch, "empty"));
  expect(result).toMatchObject({ ok: false });
});

test("refuses a manifest Core would refuse", async () => {
  const folder = await copy("bad-manifest");
  await writeFile(join(folder, "manifest.json"), "{}");
  const result = await checkPlugin(folder);
  expect(result.ok).toBe(false);
});

test("lists files the manifest names that are missing", async () => {
  const folder = await copy("missing-files");
  await rm(join(folder, "backend.js"));
  await rm(join(folder, "ui.html"));
  expect(await checkPlugin(folder)).toEqual({
    ok: false,
    problems: ["backend.js is named in the manifest but missing", "ui.html is named in the manifest but missing"],
  });
});
