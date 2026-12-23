import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPlugin } from "./check-plugin.ts";

const hello = join(import.meta.dir, "../plugins/hello");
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
  if (result.ok) expect(result.summary).toContain("3.0.0");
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

test.each([
  ["WebRTC", "<script>new window.webkitRTCPeerConnection({})</script>"],
  ["a preconnect", '<link rel="PRECONNECT" href="https://example.com">'],
  ["a DNS prefetch", "<script>link.rel = 'dns-prefetch'</script>"],
])("refuses a page with %s, which no policy of its frame stops", async (what, markup) => {
  const folder = await copy(what.replaceAll(" ", "-"));
  await writeFile(join(folder, "ui.html"), `<!doctype html>${markup}`);
  expect(await checkPlugin(folder)).toEqual({
    ok: false,
    problems: [`ui.html has ${what}: a plugin's page may reach no network`],
  });
});
